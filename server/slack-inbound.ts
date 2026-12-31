import { cacheAge } from "../shared/cache-age";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere, NotRead, whenReadable } from "./kept-file";
import { backoffMs, channelInput, firstWords, threadPost, toldPost, type ChannelAuthor, type Forward, type ThreadContext, type ThreadPost } from "../shared/channel";
import { LineNotes } from "./line-notes";
import { failedLines, imageNames, imagesFit, inOrder, ITEM_IMAGES, LineImages, type LineImage, type LineImagesOptions, type Picture } from "./line-images";
import type { SentWords } from "./telegram-decisions";
import type { ImageRef } from "../shared/images";
import { MemberChanged, MissingFilesScope, NoFileAccess, NotSlackFile, type SlackClip, type SlackMessage, type SlackPress } from "./slack";
import { NeedsFfmpeg } from "./slack-voice";
import { UnreadableVoice, type VoiceResult } from "./telegram-voice";
import { worthRetry, type SlackApi, type SlackBlock } from "./slack-api";
import { slackText } from "./slack-text";
import { compareTs, isTs } from "./slack-ts";
import type { Handled } from "../shared/slack-line";

/**
 * The developer's Slack DMs, into Follow-up (docs/channels.md#slack-conversation): collected, routed, delivered once,
 * and the answers back in the thread.
 *
 * - **A stream of thoughts is one input**, as on Telegram: a lone message goes after `firstMs` (3 s); one within
 *   `quietMs` (30 s) of the one before makes a stream that goes as ONE message once it's been quiet.
 * - **Everything goes to the Assistant** (invariant `everything-goes-to-the-assistant`), whoever posted in the thread. Every
 *   answer goes in a thread; what agents sent there is kept, and the developer's next reply brings it to the Assistant.
 * - **Nothing lost or twice.** Everything is saved to `slack/inbound.json` before the envelope leaves the socket's
 *   journal. A batch is frozen before its first try and goes again unchanged under the same key
 *   (`slack:<app>:<dm>:<first ts>-<last ts>`); the receiver's queue takes each key once. The state is per app.
 * - **Nothing disappears without a word (invariant 1282).** A forwarded message goes whole, marked as someone else's
 *   words, and never answers a decision. A part that can't be delivered (a file, an image Slack won't serve, an unknown kind) gets
 *   one line in the thread naming it, saved with the message and sent until Slack takes it.
 * - **Images** are fetched while the batch waits (server/line-images.ts) and go with it to the agent: `inbound.json` keeps
 *   what to fetch, then only the stored files' refs, so a restart goes on where it was.
 */

export type SlackInboundOptions = {
  directory: string;
  /** The connected app's key (ts and ids are per workspace and app, so the state is too), or null. */
  app: () => Promise<string | null>;
  /**
   * The one member the line answers now (invariant `slack-answers-one-user`), or null. A DM or press from anyone else is
   * ignored here too, and the DM answers go to is bound to this member: when it changes, nothing goes out until the new
   * member writes (an agent's words never reach the member before).
   */
  member?: () => Promise<string | null>;
  /** The Web API with the kept bot token, or null when not connected. */
  /** `member`: who a send is for, checked by the line under its own lock right before the request goes. */
  withApi: <T>(fn: (api: SlackApi) => Promise<T>, member?: string | null) => Promise<T | null>;
  /** One batch to the Assistant, idempotent by `key`, with its images. `noImages`: who can't take them, so the words went alone. */
  deliver: (text: string, key: string, images: ImageRef[], /** When the first of it was written. */ at: number, /** SlackMessage.unproven */ unproven: boolean) => Promise<{ noImages: string } | void>;
  /** Where fetched images are kept, and one's bytes from Slack; absent, an image is named as not delivered. */
  images?: Pick<LineImagesOptions, "store" | "load" | "ms">;
  /** The hook every outgoing text passes through (the tokens always cut out). Null drops it. */
  filter?: (text: string) => string | null | Promise<string | null>;
  /** Decisions sent here (server/telegram-decisions.ts as ChannelDecisions): a press, and typed answers they claim. */
  decide?: {
    press: (dm: string, value: string) => Promise<string | null>;
    claims: (dm: string, threadTs: string | null, text: string) => Promise<boolean>;
    typed: (dm: string, threadTs: string | null, text: string) => Promise<string | null>;
  };
  /**
   * A voice clip to text (download + server/slack-voice.ts); absent, a clip is named as not delivered. `signal` aborts when
   * the clip runs past `transcribeMs` (the download stops; the clip has failed by then).
   */
  transcribe?: (clip: SlackClip, signal: AbortSignal) => Promise<VoiceResult>;
  /** How long one clip may take end to end before it fails and batching goes on (TRANSCRIBE_MAX_MS). */
  transcribeMs?: number;
  write?: (path: string, text: string) => Promise<void>;
  quietMs?: number;
  firstMs?: number;
  retryMs?: number;
  now?: () => number;
  log?: (line: string) => void;
};

/** Always the Assistant. Saved because a version before 2.11.0, after a rollback, sends each batch to its `target`. */
type Target = { kind: "assistant" };
const ASSISTANT: Target = { kind: "assistant" };
/** `app` and `dm`: the conversation it came from, so a batch never mixes two apps' messages. */
type Item = { target: Target; key: string; ts: string; root: string; text: string; at: number; thread?: ThreadContext; kind?: "text" | "voice"; seconds?: number; transcribing?: SlackClip; app?: string | null; dm?: string; forwards?: Forward[]; undelivered?: string[]; /** Its images: still to fetch, then stored. */ fetching?: Picture[]; images?: LineImage[]; /** SlackMessage.unproven */ unproven?: true };
/** A line to the developer that must not get lost: for this member, in this DM, on this app only. */
type Note = { key: string; dm: string; root: string; text: string; member: string | null; app: string | null };
type Batch = { key: string; target: Target; items: Item[] };
/** A thread the line knows: how it starts, and what agents sent in it. */
type Thread = { root: string; words: string; posts: ThreadPost[] };
type Sent = { key: string; ts: string; /** The thread it went in (its own when it started one). */ root?: string };
type State = {
  version: 1; app?: string | null; dm: string | null; items: Item[]; batches: Batch[]; lastAt: number; prevAt?: number;
  /** The member `dm` and `last` belong to: answers go there only while it is still the line's member. */
  member?: string | null;
  /** Decision answers (typed or pressed) taken but not finished: a replay after a restart runs them again. */
  acting?: string[];
  /** The developer's newest message: its ts, and the thread an answer to it goes in. */
  last: { ts: string; root: string } | null;
  seen: string[]; delivered: string[]; threads: Thread[]; sent: Sent[]; notes?: Note[];
  /** The ts of each message handled, oldest first: the Slack plugin and the read-back know a message by it, not by its event's id. */
  stamps?: string[];
  /** What the Slack plugin took before the app came back. Not read back, but some of it may still be on its way here, so it doesn't count as handled. */
  theirs?: string[];
  /** A gap in the connection that isn't read back yet: from here on messages may be missing (docs/channels.md#slack-moved). */
  from?: string | null;
  /** The Slack plugin was given the app, and hasn't said yet what it handled (`adopt`). */
  lent?: true;
  /** Everything up to here was handled: a file from before `stamps` doesn't name each one. */
  old?: string;
  /** Threads it handed back, whose replies are still to be read. */
  adopted?: string[];
};
/** `read`: what went, as the filter left it; only of a send that went now. */
export type SlackReplyResult = { sent: boolean; ts: string | null; duplicate?: true; filtered?: true; read?: SentWords };
/** `primary`: the option the agent recommends, in Slack's own style for it. */
export type SlackButton = { text: string; data: string; primary?: true };
/** A decision's button: an option, or something it shows (server/telegram-decisions.ts `press`). */
const DECIDES = /^(?:q[as]|undo):/;

export const QUIET_MS = 30_000;
export const FIRST_MS = 3_000;
/** A typed answer brought after a gap still answers a decision this long after it was written. */
const ANSWER_MS = 10 * 60_000;
/** One clip end to end (download, decode, the engine): past this it fails, so a stuck engine never holds the batches. */
export const TRANSCRIBE_MAX_MS = 10 * 60_000;
const SEEN_KEPT = 1000, DELIVERED_KEPT = 200, THREADS_KEPT = 500, SENT_KEPT = 500, STAMPS_KEPT = 1000;
/** Read back: the newest threads of this line, and as many of those the Slack plugin hands back. */
const THREADS_READ = 20;
/** An agent's messages kept per thread, and how many of the newest threads keep them whole. */
const POSTS_KEPT = 5, WHOLE_KEPT = 50;
/** A thread as saved until 2.11.0-beta.4: whoever answered in it last got the developer's next message. */
type OldThread = { root: string; target: ChannelAuthor };
const fromOld = (t: Thread | OldThread): Thread[] => !("target" in t) ? [t]
  : t.target.kind === "agent" ? [{ root: t.root, words: "", posts: [{ agentId: t.target.agentId, label: t.target.label, text: null }] }] : [];
const EMPTY = (): State => ({ version: 1, dm: null, items: [], batches: [], lastAt: 0, last: null, seen: [], delivered: [], threads: [], sent: [] });

/** What a file from before `stamps` says of them: what waits, the batches that went (their keys end with first and last ts), the newest message. */
function stampsOf(s: State): string[] {
  const went = s.delivered.flatMap(k => /:(\d+\.\d{6})-(\d+\.\d{6})(?:\D\d+)?$/.exec(k)?.slice(1) ?? []);
  return [...new Set([...went, ...[...s.items, ...s.batches.flatMap(b => b.items)].map(i => i.ts), ...(s.last ? [s.last.ts] : [])])].filter(isTs).sort(compareTs).slice(-STAMPS_KEPT);
}

/** Slack's caps: a section's text, buttons in one actions block, blocks in one message. */
export const SECTION_MAX = 3000, ROW_MAX = 25, BLOCKS_MAX = 50;

/** Text cut into pieces of at most `max` characters, at a line break or a space when one is near the end. */
export function splitText(text: string, max = SECTION_MAX): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const at = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const cut = at > max / 2 ? at : max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\n ]/, "");
  }
  out.push(rest);
  return out;
}

/**
 * A message's blocks: its whole text as sections of at most 3000 characters (never cut off), then its buttons in rows
 * of 25 (each label at most 75 characters), so every option stays pressable; each decision's start a row of their own, and so do the ones that show something.
 * Within Slack's 50 blocks. `plain`: the
 * text as plain text, so copying it gives every character back (an-ask-carries-its-text).
 */
export function messageBlocks(text: string, buttons: readonly SlackButton[] = [], plain = false): SlackBlock[] {
  const rows: SlackBlock[] = [];
  const asks = (b: SlackButton) => b.data.slice(0, b.data.lastIndexOf(":"));
  for (let i = 0, end = 0; i < buttons.length; i = end) {
    while (end < buttons.length && end < i + ROW_MAX && asks(buttons[end]!) === asks(buttons[i]!)) end++;
    rows.push({ type: "actions", elements: buttons.slice(i, end).map((b, j) => ({ type: "button", action_id: `follow-up-${i + j}`, text: { type: "plain_text", text: b.text.slice(0, 75) }, value: b.data.slice(0, 2000), ...(b.primary ? { style: "primary" } : {}) })) });
  }
  const sections = splitText(text).slice(0, BLOCKS_MAX - rows.length).map((t): SlackBlock => ({ type: "section", text: plain ? { type: "plain_text", text: t, emoji: false } : { type: "mrkdwn", text: t } }));
  return [...sections, ...rows];
}

export class SlackInbound {
  private state: State | null = null;
  private reading: Promise<State> | null = null;
  /** Decision answers running in this process: a duplicate envelope meanwhile is still a duplicate. */
  private readonly running = new Set<string>();
  /** Clips transcribing in this process: each saved clip still transcribing has one here, or gets one on load. */
  private readonly clipping = new Set<string>();
  private lock: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private flushing: Promise<unknown> = Promise.resolve();
  private stopped = false;
  /** Ends every clip in progress when the line stops; each stays saved as transcribing. */
  private readonly stopping = new AbortController();
  private readonly notes: LineNotes<Note>;
  private readonly pictures: LineImages | null;
  private readonly fetches = new Set<string>();
  private readonly now: () => number;
  private readonly quietMs: number;
  private readonly firstMs: number;
  private readonly retryMs: number;
  private readonly transcribeMs: number;
  constructor(private readonly o: SlackInboundOptions) {
    this.now = o.now ?? Date.now;
    this.quietMs = o.quietMs ?? QUIET_MS;
    this.firstMs = Math.min(o.firstMs ?? FIRST_MS, this.quietMs);
    this.retryMs = o.retryMs ?? 5_000;
    this.transcribeMs = o.transcribeMs ?? TRANSCRIBE_MAX_MS;
    this.pictures = o.images ? new LineImages({
      ...o.images, retryMs: this.retryMs, log: line => o.log?.(`slack: ${line}`),
      final: error => error instanceof MissingFilesScope || error instanceof NoFileAccess || error instanceof NotSlackFile,
      why: error => error instanceof MissingFilesScope ? slackText.imageNeedsScope : error instanceof NoFileAccess ? slackText.imageNoAccess
        : error instanceof NotSlackFile ? slackText.imageElsewhere : slackText.imageFetchFailed(String((error as Error)?.message ?? error)),
    }) : null;
    this.notes = new LineNotes<Note>({
      list: async () => (await this.read()).notes ?? [], retryMs: this.retryMs, log: line => o.log?.(`slack: ${line}`),
      // A member who changed while it was on its way gets nothing: that refusal is final too.
      worthRetry: error => !(error instanceof MemberChanged) && worthRetry(error),
      drop: key => this.locked(async () => { const s = await this.read(); s.notes = (s.notes ?? []).filter(x => x.key !== key); await this.save(); }),
      send: async note => {
        const s = await this.locked(() => this.current());
        if ((s.app ?? null) !== note.app || s.dm !== note.dm) { o.log?.("slack: the line's app or member changed: a note meant for the one before wasn't sent"); return true; }
        const kept = (this.o.filter ? await this.o.filter(note.text) : note.text) ?? slackText.undeliveredPlain;
        if (!await this.stillMember(note.member)) return true;
        return await this.o.withApi(api => api.postMessage({ channel: note.dm, text: kept, thread_ts: note.root, key: `${note.app}:note:${note.key}` }), this.sendFor(note.member)) !== null;
      },
    });
  }

  /** Resume after a start: frozen batches go again, collected ones wait out their quiet. */
  async start(): Promise<void> {
    let s: State;
    try { s = await this.read(); } catch (error) { this.startLater(error); return; }
    if (!s.items.some(i => i.transcribing || i.fetching)) this.unread = 0;
    for (const item of s.items) { if (item.transcribing) this.clip(item.key); if (item.fetching) this.fetch(item.key); }
    if (s.batches.length) void this.flush(false); else this.schedule();
    if (s.notes?.length) this.notes.kick();
  }

  /** What was kept can't be read now: said, and started again soon (a-failed-read-is-not-nothing). */
  private startLater(error: unknown): void {
    if (this.stopped || this.restart) return;
    const wait = backoffMs(++this.unread, { min: this.retryMs, max: 60_000 });
    this.o.log?.(`slack: ${String((error as Error)?.message ?? error)}; retrying in ${Math.round(wait / 1000)} s`);
    this.restart = setTimeout(() => { this.restart = null; void this.start(); }, wait);
    (this.restart as { unref?: () => void }).unref?.();
  }
  private restart: ReturnType<typeof setTimeout> | null = null;
  /** Failed reads in a row. A start alone doesn't end them while a clip or a picture waits: what it reads can come from memory, and only one that settles says the files can be read. */
  private unread = 0;

  stop(): void {
    this.stopped = true;
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    this.stopping.abort();
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.timer = this.retryTimer = null;
    this.notes.stop();
    this.pictures?.stop();
  }

  /** The developer's DM (the socket's journal: a throw retries it, so everything is saved first). */
  async message(m: SlackMessage): Promise<void> {
    if (!await this.isMember(m.user)) return;
    const text = m.text.trim();
    const forwards = m.forwards ?? [], clip = m.clip && this.o.transcribe ? m.clip : null;
    const pictures = this.pictures ? m.pictures ?? [] : [];
    const undelivered = [...(m.undelivered ?? []), ...(this.pictures ? [] : (m.pictures ?? []).map(p => p.words)), ...(m.clip && !clip ? ["a voice clip"] : [])];
    const missing = slackText.undelivered(undelivered, m.cut);
    const root = m.threadTs ?? m.ts;
    // Words with a forward, a clip or an image beside them go on whole: only words on their own are an answer to a decision.
    // One that comes long after it was written could be for a question of that time: it goes on as words.
    const old = !!m.late && cacheAge(this.now(), m.at) > ANSWER_MS;
    const decides = !old && !!text && !forwards.length && !clip && !pictures.length && !!this.o.decide && await this.o.decide.claims(m.dm, m.threadTs, text);
    const clipKey = `${m.key}:clip`;
    // One item holds as many images as always fit one message to an agent; the rest follow as items of their own, a
    // forwarded one still under its forward.
    const parts: { key: string; fetching?: Picture[]; forwards: Forward[] }[] = [{ key: m.key, forwards, ...(pictures.length ? { fetching: pictures.slice(0, ITEM_IMAGES) } : {}) }];
    for (let i = ITEM_IMAGES; i < pictures.length; i += ITEM_IMAGES) {
      const some = pictures.slice(i, i + ITEM_IMAGES), from = [...new Set(some.flatMap(p => p.forward ?? []))];
      parts.push({ key: `${m.key}:images${i}`, forwards: from.map(f => ({ ...forwards[f]!, text: "", cut: undefined })), fetching: some.map(p => p.forward === undefined ? p : { ...p, forward: from.indexOf(p.forward) }) });
    }
    const fresh = await this.locked(async () => {
      const s = await this.current();
      const resumed = this.unfinished(s, m.key);
      if (s.seen.includes(m.key) && !resumed) return null;
      if (resumed) {
        if (decides) { this.running.add(m.key); return { kind: "letter" as const }; }
        s.acting = (s.acting ?? []).filter(k => k !== m.key); await this.save(); return null; // settled meanwhile
      }
      // The same message by another way: through the Slack plugin, or read back.
      if (s.stamps?.includes(m.ts) || m.late && this.before(s, m.ts)) return null;
      s.seen = [...s.seen, m.key].slice(-SEEN_KEPT);
      this.stamp(s, m.ts);
      s.dm = m.dm;
      if (decides && m.unproven) { this.note(s, m.key, m.dm, root, slackText.unproven); await this.save(); return { kind: "nothing" as const }; }
      if (decides) { this.begin(s, m.key); await this.save(); return { kind: "letter" as const }; }
      if (missing) this.note(s, m.key, m.dm, root, missing);
      if (!text && !clip && !forwards.length && !pictures.length) { await this.save(); return { kind: "nothing" as const }; }
      const thread = this.replyTo(s, root, m.threadTs ? null : text || forwards[0]?.text || "");
      const item = { ts: m.ts, root, at: m.at, target: ASSISTANT, thread, app: s.app ?? null, dm: m.dm, ...(m.unproven ? { unproven: true as const } : {}) };
      const extra = undelivered.length ? { undelivered } : {};
      const words = !!text || forwards.length > 0 || pictures.length > 0;
      if (words) for (const [i, p] of parts.entries()) s.items.push({ ...item, key: p.key, text: i ? "" : text, ...(p.forwards.length ? { forwards: p.forwards } : {}), ...(p.fetching ? { fetching: p.fetching } : {}), ...(i ? {} : extra) });
      if (clip) s.items.push({ ...item, key: clipKey, text: "", kind: "voice", transcribing: clip, ...(words ? {} : extra) });
      s.prevAt = s.lastAt;
      s.lastAt = this.now();
      // One that comes late (passed on by the Slack plugin, or read back) takes its place among those that still wait.
      if (m.key.startsWith("ts:")) s.items = s.items.map((i, at) => ({ i, at })).sort((a, b) => compareTs(a.i.ts, b.i.ts) || a.at - b.at).map(x => x.i);
      if (!m.key.startsWith("ts:") || !s.last || compareTs(m.ts, s.last.ts) > 0) s.last = { ts: m.ts, root };
      await this.save();
      return { kind: "item" as const };
    });
    if (!fresh) return;
    if (fresh.kind === "letter") {
      // Handled once (as Telegram's commands, invariant 1021): a throw unmarks it so the socket's retry runs it again.
      await this.once(m.key, async () => { const say = await this.o.decide!.typed(m.dm, m.threadTs, text); if (say) await this.post(m.dm, say, root, m.user);
        if (missing) { await this.locked(async () => { this.note(await this.current(), m.key, m.dm, root, missing); await this.save(); }); this.notes.kick(); } }, m.ts);
      return;
    }
    this.notes.kick();
    if (fresh.kind === "nothing") return;
    if (clip) this.clip(clipKey);
    for (const p of parts) if (p.fetching) this.fetch(p.key);
    this.schedule();
  }

  /** The thread at `root` as the Assistant's turn names it, made when it's new. What agents sent there is told once. `starts`: the words of the message that starts it (not said twice), null for a reply. */
  private replyTo(s: State, root: string, starts: string | null): ThreadContext {
    const t = s.threads.find(x => x.root === root) ?? { root, words: firstWords(starts ?? ""), posts: [] };
    this.keep(s, { ...t, posts: t.posts.map(toldPost) });
    return { id: root, words: starts === null ? t.words : "", posts: t.posts };
  }
  /** `t` as the newest thread; older ones keep only the start of what agents sent. */
  private keep(s: State, t: Thread): void {
    s.threads = [...s.threads.filter(x => x.root !== t.root), t].slice(-THREADS_KEPT);
    const old = s.threads.length - WHOLE_KEPT - 1;
    if (old >= 0) s.threads[old] = { ...s.threads[old]!, posts: s.threads[old]!.posts.map(p => p.told ? p : { ...toldPost(p), told: undefined }) };
  }

  /** A line for the developer, kept until it's sent (`notes`): saved by the caller, under the lock, with what it is about. */
  private note(s: State, key: string, dm: string, root: string, text: string): void {
    s.notes = [...(s.notes ?? []).filter(x => x.key !== key), { key, dm, root, text, member: s.member ?? null, app: s.app ?? null }];
  }

  /** The one-time code named the member: this DM is where answers go from now on, and it gets its first one at once. */
  async greet(m: { dm: string; ts: string; user: string }): Promise<void> {
    if (!await this.isMember(m.user)) return;
    await this.locked(async () => { const s = await this.current(); s.dm = m.dm; s.last = { ts: m.ts, root: m.ts }; this.stamp(s, m.ts); await this.save(); });
    await this.post(m.dm, slackText.hello, null, m.user);
  }

  /** A button under one of the app's messages (a decision's option). */
  async press(p: SlackPress): Promise<void> {
    if (!await this.isMember(p.user)) return;
    const fresh = await this.locked(async () => {
      const s = await this.current();
      const resumed = this.unfinished(s, p.key);
      if (s.seen.includes(p.key) && !resumed) return false;
      if (resumed) { this.running.add(p.key); return true; }
      s.seen = [...s.seen, p.key].slice(-SEEN_KEPT);
      if (p.unproven) { if (DECIDES.test(p.value)) this.note(s, p.key, p.dm, p.ts, slackText.unproven); await this.save(); return false; }
      if (this.o.decide && DECIDES.test(p.value)) this.begin(s, p.key);
      await this.save();
      return true;
    });
    if (p.unproven) this.notes.kick();
    if (!fresh || !this.o.decide || !DECIDES.test(p.value)) return;
    await this.once(p.key, async () => {
      const say = await this.o.decide!.press(p.dm, p.value);
      // Slack shows no toast for a press: a refusal ("Already answered.") goes in the decision's thread.
      if (say && !say.startsWith("Sent:")) await this.post(p.dm, say, p.ts, p.user);
    });
  }

  /**
   * A decision answer, once: marked unfinished (saved) before it runs and finished after, so a worker that exits in
   * between runs it again when the socket replays the envelope; a throw unmarks it so the socket's retry runs it again.
   */
  private async once(key: string, run: () => Promise<void>, ts?: string): Promise<void> {
    try { await run(); } catch (error) {
      this.running.delete(key);
      await this.locked(async () => { const s = await this.current(); s.seen = s.seen.filter(k => k !== key); if (ts) s.stamps = s.stamps?.filter(x => x !== ts); s.acting = (s.acting ?? []).filter(k => k !== key); await this.save(); });
      throw error;
    }
    this.running.delete(key);
    await this.locked(async () => { const s = await this.current(); s.acting = (s.acting ?? []).filter(k => k !== key); await this.save(); });
  }
  private stamp(s: State, ts: string): void { if (isTs(ts)) s.stamps = [...s.stamps ?? [], ts].sort(compareTs).slice(-STAMPS_KEPT); }

  private before(s: State, ts: string): boolean { return !!s.old && compareTs(ts, s.old) <= 0; }

  /** The Slack plugin has the app from here on: what it handled is asked for when the app is back. */
  async lend(): Promise<void> { await this.locked(async () => { const s = await this.current(); if (!s.lent) { s.lent = true; await this.save(); } }); }
  /** The app was with the Slack plugin, which hasn't said yet what it handled. */
  async lent(): Promise<boolean> { return this.locked(async () => !!(await this.current()).lent); }
  /** Up to where the messages are handled here, for whoever has the app next. */
  async handled(): Promise<Handled> {
    const s = await this.locked(() => this.current()), seen = [...new Set([...s.stamps ?? [], ...s.theirs ?? []])].sort(compareTs).slice(-STAMPS_KEPT);
    return { mark: s.from ?? seen.at(-1) ?? null, seen, threads: s.threads.map(t => t.root).filter(isTs).slice(-50) };
  }
  /** The app came back: what the other one handled, and from where nobody did. */
  async adopt(h: Handled): Promise<void> {
    await this.locked(async () => {
      const s = await this.current();
      s.theirs = [...new Set([...s.theirs ?? [], ...h.seen])].sort(compareTs).slice(-STAMPS_KEPT);
      s.from = h.mark ?? s.from ?? null;
      const fresh = h.threads.filter(root => !s.threads.some(t => t.root === root)).map(root => ({ root, words: "", posts: [] }));
      s.threads = [...fresh, ...s.threads.slice(-(THREADS_KEPT - fresh.length))];
      s.adopted = h.threads; delete s.lent;
      await this.save();
    });
  }
  /** Connected again after a gap: from where to read back, written down before anything new is handled. Null: nobody wrote yet. */
  async gap(): Promise<{ dm: string; mark: string; threads: string[] } | null> {
    return this.locked(async () => {
      const s = await this.current(), mark = s.from ?? s.stamps?.at(-1) ?? null;
      if (!s.dm || !mark) return null;
      if (s.from !== mark) { s.from = mark; await this.save(); }
      return { dm: s.dm, mark, threads: [...new Set([...(s.adopted ?? []).slice(-THREADS_READ), ...s.threads.map(t => t.root).filter(isTs).slice(-THREADS_READ)])] };
    });
  }
  /** Everything since `mark` is read back. */
  async caughtUp(mark: string): Promise<void> {
    await this.locked(async () => { const s = await this.current(); if (s.from === mark) { s.from = null; delete s.lent; delete s.adopted; await this.save(); } });
  }
  async knowsMessage(ts: string): Promise<boolean> { const s = await this.read(); return !!s.stamps?.includes(ts) || !!s.theirs?.includes(ts) || this.before(s, ts); }

  private begin(s: State, key: string): void { s.acting = [...(s.acting ?? []).filter(k => k !== key), key].slice(-SEEN_KEPT); this.running.add(key); }
  private unfinished(s: State, key: string): boolean { return !!s.acting?.includes(key) && !this.running.has(key); }
  /**
   * Whether `member` is still the line's member, asked right before a send (the member can change on another lock while
   * a save or the filter runs). Without the member rule (no `member` option) it always is.
   */
  /** The member a send is checked against by the line (none without the member rule). */
  private sendFor(member: string | null): string | null | undefined { return this.o.member ? member : undefined; }
  private async stillMember(member: string | null): Promise<boolean> {
    if (!this.o.member) return true;
    const now = await this.o.member(); // one that can't be read now throws: never "someone else"
    if (now !== null && now === member) return true;
    this.o.log?.("slack: the line's member changed: a message meant for the member before wasn't sent");
    return false;
  }
  private async isMember(user: string): Promise<boolean> {
    if (!this.o.member) return true;
    const member = await this.o.member();
    if (member === user) return true;
    this.o.log?.("slack: ignored a message from someone other than the line's member");
    return false;
  }

  /**
   * An agent's message to the developer (slack_send) or the line's own (an answer, a decision): mrkdwn, through the
   * filter hook, at most once per `key`. `root` is the thread it goes in: the developer's newest message's when not
   * given, or top level with `root: null` explicitly and no message yet. `by`: who says it, for the Assistant when the
   * developer replies there.
   * `plain`: the text as it is, never read as mrkdwn (nor the notification's line, which Slack reads so unless told; its &, < and > are escaped).
   */
  async reply(text: string, key: string, by: ChannelAuthor, root?: string | null, buttons: readonly SlackButton[] = [], plain = false): Promise<SlackReplyResult> {
    return this.locked(async () => {
      const s = await this.current();
      const done = s.sent.find(x => x.key === key);
      if (done) return { sent: true, ts: done.ts, duplicate: true as const };
      if (!s.dm) throw new Error("The developer hasn't written to the Slack app yet: once they DM it, answers can go there.");
      const kept = this.o.filter ? await this.o.filter(text) : text;
      if (kept === null) return { sent: false, ts: null, filtered: true as const };
      const labels = await this.labels(buttons);
      const thread = root === undefined ? s.last?.root ?? null : root;
      if (!await this.stillMember(s.member ?? null)) throw new Error("The line's member changed: nothing goes out until the new member writes to the Slack app.");
      const posted = await this.o.withApi(api => api.postMessage({ channel: s.dm!, text: plain ? slackText.escaped(kept) : kept, ...(plain ? { mrkdwn: false as const } : {}), ...(thread ? { thread_ts: thread } : {}), blocks: messageBlocks(kept, labels, plain), key: `${s.app}:${key}` }), this.sendFor(s.member ?? null));
      if (!posted) throw new Error("Slack isn't connected.");
      const at = thread ?? posted.ts;
      s.sent = [...s.sent, { key, ts: posted.ts, root: at }].slice(-SENT_KEPT);
      const read = plain ? kept : slackText.unescaped(kept), post = threadPost(by, read);
      const t = s.threads.find(x => x.root === at) ?? { root: at, words: thread ? "" : firstWords(read), posts: [] };
      this.keep(s, { ...t, posts: post ? [...t.posts, post].slice(-POSTS_KEPT) : t.posts });
      // Slack took it: it stays sent here even when the save fails (the next save writes it), so a retry never posts twice.
      await this.save().catch(error => this.o.log?.(`slack: a sent message couldn't be saved yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
      return { sent: true, ts: posted.ts, read: { text: kept, labels: labels.map(({ text, data }) => ({ text, data })) } };
    });
  }

  /** Rewrite a message the app sent (a settled decision): through the filter, with only these buttons left. */
  async edit(dm: string, ts: string, text: string, buttons: readonly SlackButton[] = []): Promise<void> {
    const kept = this.o.filter ? await this.o.filter(text) : text;
    if (kept === null) return;
    const labels = await this.labels(buttons);
    // Not connected: thrown like any failed rewrite, so the caller knows the message still says the old thing.
    if (await this.o.withApi(api => api.update({ channel: dm, ts, text: kept, blocks: messageBlocks(kept, labels) }).then(() => true)) === null) throw new Error("Slack isn't connected.");
  }

  /** A button's label is outgoing text too: through the filter, and one it drops isn't offered. */
  private async labels(buttons: readonly SlackButton[]): Promise<SlackButton[]> {
    return (await Promise.all(buttons.map(async b => ({ ...b, text: this.o.filter ? await this.o.filter(b.text) : b.text })))).filter((b): b is SlackButton => b.text !== null);
  }

  /** Start a clip's transcription unless one already runs here. It never rejects: a failure is logged, not lost. */
  private clip(key: string): void {
    if (this.stopped || !this.o.transcribe || this.clipping.has(key)) return;
    this.clipping.add(key);
    void this.transcribeItem(key)
      .then(() => { this.unread = 0; }, error => { if (error instanceof NotRead) this.startLater(error); else this.o.log?.(`slack: a clip's transcription stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`); })
      .finally(() => this.clipping.delete(key));
  }

  /**
   * A clip to text, then into its batch; the batch waits while any clip in it is transcribing. A clip that can't be read
   * leaves the batch with one line in its thread saying why (no ffmpeg, no files:read scope, a bad file, too slow). The
   * whole run is bounded by `transcribeMs`, and settling it is saved with retries, so a clip never holds the batches.
   */
  private async transcribeItem(key: string): Promise<void> {
    const item = (await this.read()).items.find(i => i.key === key);
    if (!item?.transcribing || !this.o.transcribe || this.stopped) return;
    let result: VoiceResult | null = null, why: string | null = null;
    const abort = new AbortController();
    let end!: (error: Error) => void;
    const over = new Promise<never>((_, reject) => { end = error => { abort.abort(); reject(error); }; });
    const minutes = Math.max(1, Math.round(this.transcribeMs / 60_000));
    const timer = setTimeout(() => end(new UnreadableVoice(`it took longer than ${minutes} min`)), this.transcribeMs);
    (timer as { unref?: () => void }).unref?.();
    const stop = () => end(new Error("The line stopped."));
    this.stopping.signal.addEventListener("abort", stop, { once: true });
    try { result = await Promise.race([this.o.transcribe(item.transcribing, abort.signal), over]); } catch (error) {
      if (this.stopped) return; // saved as transcribing: the next start runs it again
      if (error instanceof NotRead) throw error; // the same, once the line's files can be read
      const message = String((error as Error)?.message ?? error);
      why = error instanceof NeedsFfmpeg ? slackText.clipNeedsFfmpeg : error instanceof MissingFilesScope ? slackText.clipNeedsScope
        : error instanceof UnreadableVoice ? slackText.clipUnreadable(/\((.*)\)\.$/.exec(message)?.[1] ?? message) : slackText.clipFailed(message);
      this.o.log?.(`slack: a clip couldn't be transcribed: ${message.slice(0, 200)}`);
    } finally { clearTimeout(timer); this.stopping.signal.removeEventListener("abort", stop); } // the signal aborts only at the deadline or a stop: a finished clip's recording stays
    for (let attempt = 1; !this.stopped; attempt++) {
      try {
        await this.locked(async () => {
          const s = await this.current();
          const at = s.items.findIndex(i => i.key === key);
          if (at < 0) return;
          const mine = s.items[at];
          if (result?.text && mine.transcribing?.theirs) s.items[at] = { ...mine, kind: "text", transcribing: undefined, forwards: [{ by: null, where: null, at: null, text: result.text, seconds: result.seconds }] };
          else if (result && result.text) {
            s.items[at] = { ...mine, text: result.text, seconds: result.seconds, transcribing: undefined };
            // A thread that starts with a clip is named by its words.
            const t = s.threads.find(x => x.root === mine.root && mine.ts === mine.root);
            if (t && !t.words) t.words = firstWords(result.text);
          }
          else { s.items.splice(at, 1); why ??= slackText.clipUnreadable("no words in it"); }
          // Only to the member the clip came from, in its own DM and thread, while they're still the line's member on this
          // app: after a change of member (current() forgets the DM) or of app, the notice goes nowhere.
          if (why && mine.dm && s.dm === mine.dm && (mine.app ?? null) === (s.app ?? null)) this.note(s, key, mine.dm, mine.root, why);
          await this.save();
        });
        this.notes.kick();
        break;
      } catch (error) {
        // Not saved: the result is kept here and saving goes again, so the saved clip never waits on nothing.
        this.o.log?.(`slack: a transcribed clip couldn't be saved yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        await new Promise<void>(resolve => { const t = setTimeout(resolve, backoffMs(attempt, { min: this.retryMs, max: 60_000 })); (t as { unref?: () => void }).unref?.(); });
      }
    }
    this.schedule(0);
  }

  /** Fetch an item's images unless that already runs here; the batch waits for them, each bounded in time. */
  private fetch(key: string): void {
    if (this.stopped || !this.pictures || this.fetches.has(key)) return;
    this.fetches.add(key);
    void this.fetchItem(key, this.pictures)
      .then(() => { this.unread = 0; }, error => { if (error instanceof NotRead) this.startLater(error); else this.o.log?.(`slack: fetching images stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`); })
      .finally(() => this.fetches.delete(key));
  }
  /** The item with its images stored; one that couldn't be fetched is named in the thread with why, and to the agent. */
  private async fetchItem(key: string, pictures: LineImages): Promise<void> {
    const item = (await this.read()).items.find(i => i.key === key);
    if (!item?.fetching) return;
    const { images, failed } = await pictures.get(item.fetching);
    let kept = false;
    // Stopping: what's saved still says "fetching", so the next worker fetches again.
    for (let attempt = 1; !this.stopped && !kept; attempt++) {
      try {
        kept = await this.locked(async () => {
          const s = await this.current(), at = s.items.findIndex(i => i.key === key);
          if (at < 0) return false;
          const { fetching: _, ...mine } = s.items[at];
          const next: Item = { ...mine, ...(images.length ? { images } : {}), ...(failed.length ? { undelivered: [...(mine.undelivered ?? []), ...failed.map(f => f.words)] } : {}) };
          if (next.text || images.length || next.forwards?.some(f => f.text)) s.items[at] = next; else s.items.splice(at, 1);
          if (failed.length && mine.dm && s.dm === mine.dm && (mine.app ?? null) === (s.app ?? null)) this.note(s, `${key}:images`, mine.dm, mine.root, slackText.imagesFailed(failedLines(failed)));
          await this.save();
          return true;
        });
        break;
      } catch (error) {
        this.o.log?.(`slack: fetched images couldn't be saved yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        await new Promise<void>(resolve => { const t = setTimeout(resolve, backoffMs(attempt, { min: this.retryMs, max: 60_000 })); (t as { unref?: () => void }).unref?.(); });
      }
    }
    if (!kept) await pictures.remove(images);
    if (this.stopped) return;
    this.notes.kick();
    this.schedule(0);
  }

  /** The DM and the thread of the developer's newest message (where an answer goes), or null before any. */
  async lastMessage(): Promise<{ dm: string; root: string } | null> {
    const s = await this.read();
    return s.dm && s.last ? { dm: s.dm, root: s.last.root } : null;
  }
  /** Whether `root` is a thread this line knows (slack_send's `thread`). */
  async knows(root: string): Promise<boolean> { return this.locked(async () => (await this.current()).threads.some(t => t.root === root)); }
  /** The last message agents or the Assistant sent in the thread at `root`. */
  async newest(root: string): Promise<string | null> { return (await this.read()).sent.findLast(x => x.root === root)?.ts ?? null; }
  /** The DM, once the developer wrote: only this app's and the line's member's, never one left from those before. */
  async dm(): Promise<string | null> {
    const s = await this.read(), app = await this.o.app();
    if (!s.dm || app === null || (s.app ?? null) !== app) return null;
    if (!this.o.member) return s.dm;
    const member = await this.o.member();
    // No member in the state (saved before it was kept): `current` takes it as the line's too.
    return member !== null && (s.member ?? member) === member ? s.dm : null;
  }
  /** When the developer last wrote (ms), or null. */
  async lastAt(): Promise<number | null> { const s = await this.read(); return s.lastAt || null; }

  /** What's collected and waiting (status and tests). */
  async pending(): Promise<{ items: number; batches: number }> {
    const s = await this.read();
    return { items: s.items.length, batches: s.batches.length };
  }

  private schedule(delayMs?: number): void {
    if (this.stopped || !this.state?.items.length || this.transcribing(this.state)) return; // a clip in transcription, or images on their way, reschedule when they end
    if (this.timer) clearTimeout(this.timer);
    const s = this.state;
    const wait = delayMs ?? Math.max(0, s.lastAt + this.waitFor(s) - this.now());
    this.timer = setTimeout(() => { this.timer = null; void this.flush(false); }, wait);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private transcribing(s: State): boolean { return s.items.some(i => i.transcribing || i.fetching); }

  private waitFor(s: State): number {
    const lone = s.items.every(i => i.ts === s.items[0].ts) && /* words with a clip are one message */ s.lastAt - (s.prevAt ?? 0) >= this.quietMs;
    return lone ? this.firstMs : this.quietMs;
  }

  private flush(now: boolean): Promise<void> {
    const run = this.flushing.then(() => this.flushOnce(now));
    this.flushing = run.catch(error => { this.o.log?.(`slack: flush failed: ${String((error as Error)?.message ?? error)}`); this.retry(); });
    return run;
  }

  private async flushOnce(now: boolean): Promise<void> {
    const plan = await this.locked(async () => {
      const s = await this.current();
      const due = !this.transcribing(s) && (now || this.now() >= s.lastAt + this.waitFor(s));
      if (s.items.length && due) {
        const out: Batch[] = [];
        const from = (i: Item) => `${i.app ?? s.app ?? "app"}:${i.dm ?? s.dm}`;
        for (const item of s.items) {
          const last = out[out.length - 1];
          // One batch is one conversation: the same app and DM (an app switched meanwhile never merges).
          if (last && from(last.items[0]) === from(item) && last.items[0].unproven === item.unproven && imagesFit(last.items, item)) last.items.push(item);
          else out.push({ key: "", target: ASSISTANT, items: [item] });
        }
        for (const b of out) b.key = `slack:${from(b.items[0])}:${b.items[0].ts}-${b.items[b.items.length - 1].ts}`;
        // One message's images can fill two batches: the same first and last ts, never the same key.
        for (const b of out) { const same = out.filter(x => x.key === b.key); for (let n = 1; n < same.length; n++) same[n].key += "#" + (n + 1); }
        s.batches = [...s.batches, ...out];
        s.items = [];
        await this.save();
      }
      return { batches: [...s.batches], early: s.items.length > 0 && !due };
    });
    for (const batch of plan.batches) {
      let noImages: string | null = null;
      const images = batch.items.flatMap(i => inOrder(i.images));
      if (!(await this.read()).delivered.includes(batch.key)) {
        try {
          const done = await this.o.deliver(channelInput({ channel: "slack", name: "", items: batch.items.map(i => ({ kind: i.kind ?? "text", text: i.text, at: i.at, ...(i.seconds !== undefined ? { seconds: i.seconds } : {}), ...imageNames(i), ...(i.undelivered ? { undelivered: i.undelivered } : {}), ...(i.thread ? { thread: i.thread } : {}) })), unproven: !!batch.items[0]?.unproven }), batch.key, images.map(({ forward: _, ...ref }) => ref), Math.min(...batch.items.map(i => i.at)), !!batch.items[0]?.unproven);
          noImages = done?.noImages ?? null;
        } catch (error) {
          this.o.log?.(`slack: delivering a batch failed: ${String((error as Error)?.message ?? error)}`);
          this.retry();
          if (plan.early) this.schedule();
          return;
        }
      }
      await this.locked(async () => {
        const st = await this.read();
        st.delivered = [...st.delivered.filter(k => k !== batch.key), batch.key].slice(-DELIVERED_KEPT);
        st.batches = st.batches.filter(b => b.key !== batch.key);
        const first = batch.items.find(i => i.images?.length);
        if (noImages && first?.dm && st.dm === first.dm && (first.app ?? null) === (st.app ?? null)) this.note(st, `${batch.key}:images`, first.dm, first.root, slackText.imagesNotTaken(images.length, noImages));
        await this.save();
      });
      if (noImages) { await this.pictures?.remove(images); this.notes.kick(); }
    }
    this.failures = 0;
    if (plan.early) this.schedule();
  }

  private retry(): void {
    if (this.stopped) return;
    this.failures++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.flush(false); }, backoffMs(this.failures, { min: this.retryMs, max: 60_000 }));
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  /**
   * The line's own short note (a decision's answer, a refusal): through the filter, never twice for the same words in a thread.
   * `member` is who it's for: checked again just before it goes (invariant 1110.2), so a member changed meanwhile gets
   * nothing meant for the one before. When a file it needs can't be read now, it goes by itself once it can: what it
   * answers is done and never runs again for it.
   */
  private async post(dm: string, text: string, root: string | null, member: string | null): Promise<void> {
    const failed = (error: unknown) => this.o.log?.(`slack: sending failed: ${String((error as Error)?.message ?? error)}`);
    const send = async () => {
      const kept = this.o.filter ? await this.o.filter(text) : text;
      if (kept === null || !await this.stillMember(member)) return;
      await this.o.withApi(api => api.postMessage({ channel: dm, text: kept, ...(root ? { thread_ts: root } : {}) }), this.sendFor(member));
    };
    try { await send(); } catch (error) {
      failed(error);
      if (error instanceof NotRead) void whenReadable(send, this.stopping.signal, this.retryMs).catch(failed);
    }
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn).catch(error => { this.state = null; throw error; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  /** The state, loaded once: callers that arrive while it loads share that one load (never two objects). */
  private read(): Promise<State> {
    if (this.state) return Promise.resolve(this.state);
    return this.reading ??= this.load().finally(() => { this.reading = null; });
  }
  private async load(): Promise<State> {
    const s = await jsonIfThere<State>(join(this.o.directory, "inbound.json"));
    const loaded = s?.version === 1 && Array.isArray(s.items) ? { ...EMPTY(), ...s } : EMPTY();
    if (this.state) return this.state;
    loaded.threads = loaded.threads.flatMap(fromOld);
    // A file from before 2.11.0: what waited for an agent goes to the Assistant, naming the agent it answers.
    for (const item of [...loaded.items, ...loaded.batches.flatMap(b => b.items)] as (Omit<Item, "target"> & { target: ChannelAuthor })[]) {
      if (item.target?.kind === "agent" && !item.thread) item.thread = { id: item.root, words: "", posts: fromOld({ root: item.root, target: item.target })[0]!.posts };
      item.target = ASSISTANT;
    }
    for (const batch of loaded.batches) batch.target = ASSISTANT;
    if (!loaded.stamps) { loaded.stamps = stampsOf(loaded); loaded.old = loaded.stamps.at(-1); }
    this.state = loaded;
    // A clip saved as transcribing with nothing running here (a restart, a reload after a failed save) starts again.
    for (const item of loaded.items) if (item.transcribing || item.fetching) queueMicrotask(() => { this.clip(item.key); this.fetch(item.key); });
    return loaded;
  }
  /** The state for this app: another app's (or workspace's) ts, threads and keys mean nothing here. */
  private async current(): Promise<State> {
    const s = await this.read();
    const app = await this.o.app();
    if (app !== null && (s.app ?? null) !== app) { s.seen = []; s.threads = []; s.delivered = []; s.sent = []; s.dm = null; s.last = null; s.app = app; s.member = null; s.stamps = []; s.theirs = undefined; s.from = null; delete s.old; delete s.adopted; delete s.lent; }
    if (this.o.member) {
      // The DM answers go to belongs to the member who wrote it: another member set since means none until they write.
      const member = await this.o.member();
      if ((s.member ?? null) !== member) { if ((s.member ?? null) !== null || member === null) { s.dm = null; s.last = null; s.threads = []; s.stamps = []; s.theirs = undefined; s.from = null; delete s.old; delete s.adopted; } s.member = member; }
    }
    return s;
  }
  private async save(): Promise<void> {
    if (this.stopped) throw new Error("Slack inbound stopped.");
    if (!this.state) throw new Error("Slack inbound has nothing loaded to save."); // never "null" over what waits
    const path = join(this.o.directory, "inbound.json");
    const text = JSON.stringify(this.state);
    if (this.o.write) await this.o.write(path, text); else await writeFileAtomic(path, text, { mkdir: true });
  }
}
