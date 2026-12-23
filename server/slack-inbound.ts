import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { backoffMs, channelInput, type ChannelTarget, type Forward } from "../shared/channel";
import { LineNotes } from "./line-notes";
import { MemberChanged, MissingFilesScope, type SlackClip, type SlackMessage, type SlackPress } from "./slack";
import { NeedsFfmpeg } from "./slack-voice";
import { UnreadableVoice, type VoiceResult } from "./telegram-voice";
import { worthRetry, type SlackApi, type SlackBlock } from "./slack-api";
import { slackText } from "./slack-text";

/**
 * The developer's Slack DMs, into Follow-up (docs/channels.md#slack-conversation): collected, routed, delivered once,
 * and the answers back in the thread.
 *
 * - **A stream of thoughts is one input**, as on Telegram: a lone message goes after `firstMs` (3 s); one within
 *   `quietMs` (30 s) of the one before makes a stream that goes as ONE message once it's been quiet.
 * - **Threads.** Every answer goes in the thread of the developer's message it answers. A reply in a thread where an
 *   agent answered goes to that agent; anything else goes to the Assistant.
 * - **Nothing lost or twice.** Everything is saved to `slack/inbound.json` before the envelope leaves the socket's
 *   journal. A batch is frozen before its first try and goes again unchanged under the same key
 *   (`slack:<app>:<dm>:<first ts>-<last ts>`); the receiver's queue takes each key once. The state is per app.
 * - **Nothing disappears without a word (invariant 1282).** A forwarded message goes whole, marked as someone else's
 *   words, and never answers a decision. A part that can't be delivered (an image, a file, an unknown kind) gets one line
 *   in the thread naming it, saved with the message and sent until Slack takes it.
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
  /** One batch to its target, idempotent by `key`. */
  deliver: (target: ChannelTarget, text: string, key: string) => Promise<void>;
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

/** `app` and `dm`: the conversation it came from, so a batch never mixes two apps' messages. */
type Item = { key: string; ts: string; root: string; text: string; at: number; target: ChannelTarget; kind?: "text" | "voice"; seconds?: number; transcribing?: SlackClip; app?: string | null; dm?: string; forwards?: Forward[]; undelivered?: string[] };
/** A line to the developer that must not get lost: for this member, in this DM, on this app only. */
type Note = { key: string; dm: string; root: string; text: string; member: string | null; app: string | null };
type Batch = { key: string; target: ChannelTarget; items: Item[] };
type Thread = { root: string; target: ChannelTarget };
type Sent = { key: string; ts: string };
type State = {
  version: 1; app?: string | null; dm: string | null; items: Item[]; batches: Batch[]; lastAt: number; prevAt?: number;
  /** The member `dm` and `last` belong to: answers go there only while it is still the line's member. */
  member?: string | null;
  /** Decision answers (typed or pressed) taken but not finished: a replay after a restart runs them again. */
  acting?: string[];
  /** The developer's newest message: its ts, and the thread an answer to it goes in. */
  last: { ts: string; root: string } | null;
  seen: string[]; delivered: string[]; threads: Thread[]; sent: Sent[]; notes?: Note[];
};
export type SlackReplyResult = { sent: boolean; ts: string | null; duplicate?: true; filtered?: true };
export type SlackButton = { text: string; data: string };

export const QUIET_MS = 30_000;
export const FIRST_MS = 3_000;
/** One clip end to end (download, decode, the engine): past this it fails, so a stuck engine never holds the batches. */
export const TRANSCRIBE_MAX_MS = 10 * 60_000;
const SEEN_KEPT = 1000, DELIVERED_KEPT = 200, THREADS_KEPT = 500, SENT_KEPT = 500;
const ASSISTANT: ChannelTarget = { kind: "assistant" };
const sameTarget = (a: ChannelTarget, b: ChannelTarget) => a.kind === b.kind && (a.kind === "assistant" || a.agentId === (b as { agentId: string }).agentId);
const EMPTY = (): State => ({ version: 1, dm: null, items: [], batches: [], lastAt: 0, last: null, seen: [], delivered: [], threads: [], sent: [] });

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
 * of 25 (each label at most 75 characters), so every option stays pressable. Within Slack's 50 blocks. `plain`: the
 * text as plain text, so copying it gives every character back (an-ask-carries-its-text).
 */
export function messageBlocks(text: string, buttons: readonly SlackButton[] = [], plain = false): SlackBlock[] {
  const rows: SlackBlock[] = [];
  for (let i = 0; i < buttons.length; i += ROW_MAX) {
    rows.push({ type: "actions", elements: buttons.slice(i, i + ROW_MAX).map((b, j) => ({ type: "button", action_id: `follow-up-${i + j}`, text: { type: "plain_text", text: b.text.slice(0, 75) }, value: b.data.slice(0, 2000) })) });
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
  private readonly notes: LineNotes<Note>;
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
        return await this.o.withApi(api => api.postMessage({ channel: note.dm, text: kept, thread_ts: note.root }), this.sendFor(note.member)) !== null;
      },
    });
  }

  /** Resume after a start: frozen batches go again, collected ones wait out their quiet. */
  async start(): Promise<void> {
    const s = await this.read();
    for (const item of s.items) if (item.transcribing) this.clip(item.key);
    if (s.batches.length) void this.flush(false); else this.schedule();
    if (s.notes?.length) this.notes.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.timer = this.retryTimer = null;
    this.notes.stop();
  }

  /** The developer's DM (the socket's journal: a throw retries it, so everything is saved first). */
  async message(m: SlackMessage): Promise<void> {
    if (!await this.isMember(m.user)) return;
    const text = m.text.trim();
    const forwards = m.forwards ?? [], clip = m.clip && this.o.transcribe ? m.clip : null;
    const undelivered = [...(m.undelivered ?? []), ...(m.clip && !clip ? ["a voice clip"] : [])];
    const missing = slackText.undelivered(undelivered, m.cut);
    const root = m.threadTs ?? m.ts;
    // Words with a forward or a clip beside them go on whole: only words on their own are an answer to a decision.
    const decides = !!text && !forwards.length && !clip && !!this.o.decide && await this.o.decide.claims(m.dm, m.threadTs, text);
    const clipKey = `${m.key}:clip`;
    const fresh = await this.locked(async () => {
      const s = await this.current();
      const resumed = this.unfinished(s, m.key);
      if (s.seen.includes(m.key) && !resumed) return null;
      if (resumed) {
        if (decides) { this.running.add(m.key); return { kind: "letter" as const }; }
        s.acting = (s.acting ?? []).filter(k => k !== m.key); await this.save(); return null; // settled meanwhile
      }
      s.seen = [...s.seen, m.key].slice(-SEEN_KEPT);
      s.dm = m.dm;
      if (decides) { this.begin(s, m.key); await this.save(); return { kind: "letter" as const }; }
      if (missing) this.note(s, m.key, m.dm, root, missing);
      if (!text && !clip && !forwards.length) { await this.save(); return { kind: "nothing" as const }; }
      const target = (m.threadTs ? s.threads.find(t => t.root === m.threadTs)?.target : null) ?? ASSISTANT;
      const item = { ts: m.ts, root, at: m.at, target, app: s.app ?? null, dm: m.dm };
      const extra = { ...(forwards.length ? { forwards } : {}), ...(undelivered.length ? { undelivered } : {}) };
      const words = !!text || forwards.length > 0;
      if (words) s.items.push({ ...item, key: m.key, text, ...extra });
      if (clip) s.items.push({ ...item, key: clipKey, text: "", kind: "voice", transcribing: clip, ...(words ? {} : extra) });
      s.prevAt = s.lastAt;
      s.lastAt = this.now();
      s.last = { ts: m.ts, root };
      await this.save();
      return { kind: "item" as const };
    });
    if (!fresh) return;
    if (fresh.kind === "letter") {
      // Handled once (as Telegram's commands, invariant 1021): a throw unmarks it so the socket's retry runs it again.
      await this.once(m.key, async () => { const say = await this.o.decide!.typed(m.dm, m.threadTs, text); if (say) await this.post(m.dm, say, root, m.user);
        if (missing) { await this.locked(async () => { this.note(await this.current(), m.key, m.dm, root, missing); await this.save(); }); this.notes.kick(); } });
      return;
    }
    this.notes.kick();
    if (fresh.kind === "nothing") return;
    if (clip) this.clip(clipKey);
    this.schedule();
  }

  /** A line for the developer, kept until it's sent (`notes`): saved by the caller, under the lock, with what it is about. */
  private note(s: State, key: string, dm: string, root: string, text: string): void {
    s.notes = [...(s.notes ?? []).filter(x => x.key !== key), { key, dm, root, text, member: s.member ?? null, app: s.app ?? null }];
  }

  /** The one-time code named the member: this DM is where answers go from now on, and it gets its first one at once. */
  async greet(m: { dm: string; ts: string; user: string }): Promise<void> {
    if (!await this.isMember(m.user)) return;
    await this.locked(async () => { const s = await this.current(); s.dm = m.dm; s.last = { ts: m.ts, root: m.ts }; await this.save(); });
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
      if (this.o.decide && p.value.startsWith("qa:")) this.begin(s, p.key);
      await this.save();
      return true;
    });
    if (!fresh || !this.o.decide || !p.value.startsWith("qa:")) return;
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
  private async once(key: string, run: () => Promise<void>): Promise<void> {
    try { await run(); } catch (error) {
      this.running.delete(key);
      await this.locked(async () => { const s = await this.current(); s.seen = s.seen.filter(k => k !== key); s.acting = (s.acting ?? []).filter(k => k !== key); await this.save(); });
      throw error;
    }
    this.running.delete(key);
    await this.locked(async () => { const s = await this.current(); s.acting = (s.acting ?? []).filter(k => k !== key); await this.save(); });
  }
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
    const now = await this.o.member().catch(() => null);
    if (now !== null && now === member) return true;
    this.o.log?.("slack: the line's member changed: a message meant for the member before wasn't sent");
    return false;
  }
  private async isMember(user: string): Promise<boolean> {
    if (!this.o.member) return true;
    const member = await this.o.member().catch(() => null);
    if (member === user) return true;
    this.o.log?.("slack: ignored a message from someone other than the line's member");
    return false;
  }

  /**
   * An agent's message to the developer (slack_send) or the line's own (an answer, a decision): mrkdwn, through the
   * filter hook, at most once per `key`. `root` is the thread it goes in: the developer's newest message's when not
   * given, or top level with `root: null` explicitly and no message yet. A reply in its thread goes to `target`.
   * `plain`: the text as it is, never read as mrkdwn (nor the notification's line, which Slack reads so unless told; its &, < and > are escaped).
   */
  async reply(text: string, key: string, target: ChannelTarget, root?: string | null, buttons: readonly SlackButton[] = [], plain = false): Promise<SlackReplyResult> {
    return this.locked(async () => {
      const s = await this.current();
      const done = s.sent.find(x => x.key === key);
      if (done) return { sent: true, ts: done.ts, duplicate: true as const };
      if (!s.dm) throw new Error("The developer hasn't written to the Slack app yet: once they DM it, answers can go there.");
      const kept = this.o.filter ? await this.o.filter(text) : text;
      if (kept === null) return { sent: false, ts: null, filtered: true as const };
      const labels = await Promise.all(buttons.map(async b => ({ ...b, text: this.o.filter ? await this.o.filter(b.text) : b.text })));
      const thread = root === undefined ? s.last?.root ?? null : root;
      if (!await this.stillMember(s.member ?? null)) throw new Error("The line's member changed: nothing goes out until the new member writes to the Slack app.");
      const posted = await this.o.withApi(api => api.postMessage({ channel: s.dm!, text: plain ? slackText.escaped(kept) : kept, ...(plain ? { mrkdwn: false as const } : {}), ...(thread ? { thread_ts: thread } : {}), blocks: messageBlocks(kept, labels.filter((b): b is SlackButton => b.text !== null), plain) }), this.sendFor(s.member ?? null));
      if (!posted) throw new Error("Slack isn't connected.");
      s.sent = [...s.sent, { key, ts: posted.ts }].slice(-SENT_KEPT);
      const at = thread ?? posted.ts;
      s.threads = [...s.threads.filter(t => t.root !== at), { root: at, target }].slice(-THREADS_KEPT);
      // Slack took it: it stays sent here even when the save fails (the next save writes it), so a retry never posts twice.
      await this.save().catch(error => this.o.log?.(`slack: a sent message couldn't be saved yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
      return { sent: true, ts: posted.ts };
    });
  }

  /** Rewrite a message the app sent (a settled decision): through the filter, its buttons gone. */
  async edit(dm: string, ts: string, text: string): Promise<void> {
    const kept = this.o.filter ? await this.o.filter(text) : text;
    if (kept === null) return;
    await this.o.withApi(api => api.update({ channel: dm, ts, text: kept, blocks: messageBlocks(kept) }));
  }

  /** Start a clip's transcription unless one already runs here. It never rejects: a failure is logged, not lost. */
  private clip(key: string): void {
    if (this.stopped || !this.o.transcribe || this.clipping.has(key)) return;
    this.clipping.add(key);
    void this.transcribeItem(key)
      .catch(error => this.o.log?.(`slack: a clip's transcription stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`))
      .finally(() => this.clipping.delete(key));
  }

  /**
   * A clip to text, then into its batch; the batch waits while any clip in it is transcribing. A clip that can't be read
   * leaves the batch with one line in its thread saying why (no ffmpeg, no files:read scope, a bad file, too slow). The
   * whole run is bounded by `transcribeMs`, and settling it is saved with retries, so a clip never holds the batches.
   */
  private async transcribeItem(key: string): Promise<void> {
    const item = (await this.read()).items.find(i => i.key === key);
    if (!item?.transcribing || !this.o.transcribe) return;
    let result: VoiceResult | null = null, why: string | null = null;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const minutes = Math.max(1, Math.round(this.transcribeMs / 60_000));
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new UnreadableVoice(`it took longer than ${minutes} min`)); }, this.transcribeMs);
      (timer as { unref?: () => void }).unref?.();
    });
    try { result = await Promise.race([this.o.transcribe(item.transcribing, abort.signal), deadline]); } catch (error) {
      const message = String((error as Error)?.message ?? error);
      why = error instanceof NeedsFfmpeg ? slackText.clipNeedsFfmpeg : error instanceof MissingFilesScope ? slackText.clipNeedsScope
        : error instanceof UnreadableVoice ? slackText.clipUnreadable(/\((.*)\)\.$/.exec(message)?.[1] ?? message) : slackText.clipFailed(message);
      this.o.log?.(`slack: a clip couldn't be transcribed: ${message.slice(0, 200)}`);
    } finally { clearTimeout(timer); } // the signal aborts only at the deadline: a finished clip's recording stays
    for (let attempt = 1; !this.stopped; attempt++) {
      try {
        await this.locked(async () => {
          const s = await this.current();
          const at = s.items.findIndex(i => i.key === key);
          if (at < 0) return;
          const mine = s.items[at];
          if (result?.text && mine.transcribing?.theirs) s.items[at] = { ...mine, kind: "text", transcribing: undefined, forwards: [{ by: null, where: null, at: null, text: result.text, seconds: result.seconds }] };
          else if (result && result.text) { s.items[at] = { ...mine, text: result.text, seconds: result.seconds, transcribing: undefined }; }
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

  /** The DM and the thread of the developer's newest message (where an answer goes), or null before any. */
  async lastMessage(): Promise<{ dm: string; root: string } | null> {
    const s = await this.read();
    return s.dm && s.last ? { dm: s.dm, root: s.last.root } : null;
  }
  /** The DM, once the developer wrote. */
  async dm(): Promise<string | null> { return (await this.read()).dm; }
  /** When the developer last wrote (ms), or null. */
  async lastAt(): Promise<number | null> { const s = await this.read(); return s.lastAt || null; }

  /** What's collected and waiting (status and tests). */
  async pending(): Promise<{ items: number; batches: number }> {
    const s = await this.read();
    return { items: s.items.length, batches: s.batches.length };
  }

  private schedule(delayMs?: number): void {
    if (this.stopped || !this.state?.items.length || this.transcribing(this.state)) return; // a clip in transcription reschedules when it ends
    if (this.timer) clearTimeout(this.timer);
    const s = this.state;
    const wait = delayMs ?? Math.max(0, s.lastAt + this.waitFor(s) - this.now());
    this.timer = setTimeout(() => { this.timer = null; void this.flush(false); }, wait);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private transcribing(s: State): boolean { return s.items.some(i => i.transcribing); }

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
          // One batch is one conversation: the same target, app and DM (an app switched meanwhile never merges).
          if (last && sameTarget(last.target, item.target) && from(last.items[0]) === from(item)) last.items.push(item);
          else out.push({ key: "", target: item.target, items: [item] });
        }
        for (const b of out) b.key = `slack:${from(b.items[0])}:${b.items[0].ts}-${b.items[b.items.length - 1].ts}`;
        s.batches = [...s.batches, ...out];
        s.items = [];
        await this.save();
      }
      return { batches: [...s.batches], early: s.items.length > 0 && !due };
    });
    for (const batch of plan.batches) {
      if (!(await this.read()).delivered.includes(batch.key)) {
        try {
          await this.o.deliver(batch.target, channelInput({ channel: "slack", name: "", items: batch.items.map(i => ({ kind: i.kind ?? "text", text: i.text, at: i.at, ...(i.seconds !== undefined ? { seconds: i.seconds } : {}), ...(i.forwards ? { forwards: i.forwards } : {}), ...(i.undelivered ? { undelivered: i.undelivered } : {}) })) }), batch.key);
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
        await this.save();
      });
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
   * nothing meant for the one before.
   */
  private async post(dm: string, text: string, root: string | null, member: string | null): Promise<void> {
    const kept = this.o.filter ? await this.o.filter(text) : text;
    if (kept === null || !await this.stillMember(member)) return;
    try { await this.o.withApi(api => api.postMessage({ channel: dm, text: kept, ...(root ? { thread_ts: root } : {}) }), this.sendFor(member)); }
    catch (error) { this.o.log?.(`slack: sending failed: ${String((error as Error)?.message ?? error)}`); }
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
    let loaded = EMPTY();
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, "inbound.json"), "utf8")) as State;
      if (s?.version === 1 && Array.isArray(s.items)) loaded = { ...EMPTY(), ...s };
    } catch { /* none yet */ }
    if (this.state) return this.state;
    this.state = loaded;
    // A clip saved as transcribing with nothing running here (a restart, a reload after a failed save) starts again.
    for (const item of loaded.items) if (item.transcribing) queueMicrotask(() => this.clip(item.key));
    return loaded;
  }
  /** The state for this app: another app's (or workspace's) ts, threads and keys mean nothing here. */
  private async current(): Promise<State> {
    const s = await this.read();
    const app = await this.o.app().catch(() => null);
    if (app !== null && (s.app ?? null) !== app) { s.seen = []; s.threads = []; s.delivered = []; s.sent = []; s.dm = null; s.last = null; s.app = app; s.member = null; }
    if (this.o.member) {
      // The DM answers go to belongs to the member who wrote it: another member set since means none until they write.
      const member = await this.o.member().catch(() => null);
      if ((s.member ?? null) !== member) { if ((s.member ?? null) !== null || member === null) { s.dm = null; s.last = null; s.threads = []; } s.member = member; }
    }
    return s;
  }
  private async save(): Promise<void> {
    if (this.stopped) throw new Error("Slack inbound stopped.");
    const path = join(this.o.directory, "inbound.json");
    const text = JSON.stringify(this.state);
    if (this.o.write) await this.o.write(path, text); else await writeFileAtomic(path, text, { mkdir: true });
  }
}
