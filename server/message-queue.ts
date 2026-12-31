import { isAbsolute, join, relative } from "node:path";
import { realpathNearest } from "./write-through";
import { tmpdir } from "node:os";
import { envelopeRank, MESSAGE_STUCK_MS, PASEO_UNREACHABLE, PROBE_MS, PROBE_SLOW_MS, PROBE_BACKOFF_AFTER_MS, envelopeText, ambiguousDelay, GONE_REASON, QUEUE_ATTEMPT_MS, QUEUE_CAP_MS, QUEUE_QUIET_MS, QUEUE_HANDED, QUEUE_RECENT, neverLeftDelay, queueItemSchema, readQueue, writtenQueue, type QueueFile, type QueueItem, type QueueItemInput, type NewQueueItem, type QueueKind, type DeliveryReceipt, deliveryReceipt } from "../shared/queue";
import { ConversationGone, DeliveryDeferred, idRefused, realTimers, stableMessageId, withDeadline, type Timers } from "./delivery";
import { WriteBehind, type WriteHealth } from "./write-behind";
import type { Workspace } from "../shared/model";
import type { ImageRef } from "../shared/images";
import { forwardMarker } from "../shared/message-sender";
import { STOPPED_REASON } from "../shared/stopped-prompt";

/** The image files a queue item references (server/image-store.ts ImageStore). */
export interface QueueImages {
  read(refs: readonly ImageRef[]): Promise<{ data: string; mimeType: string }[]>;
  remove(refs: readonly ImageRef[]): Promise<void>;
}

/**
 * a-message-is-saved-before-sent-and-arrives-once: one durable outbox (queue.json) and one sender per workspace.
 *
 * - Every message is in queue.json before anything talks to Paseo: the send marks its items `sending` with the
 *   envelope's messageId and waits for that write (one awaited write per send; the outcome rides the next coalesced
 *   write). A reload between the two leaves `sending`, read back as `uncertain`.
 * - A send that never left (Paseo unreachable, no agent, a permission prompt, Session Guard) retries on NEVER_LEFT_MS
 *   forever, and at once on worker start and when the daemon connection comes back. It never ends in failed.
 * - A send that left unconfirmed (an error after the message went out, the attempt's deadline) is `uncertain`: before
 *   any resend the agent's chat is read for the messageId (Courier.arrived). There: sent. Not there: resent. Unknown:
 *   the next AMBIGUOUS_MS step, its last step repeating until the chat can tell: never failed. Only a gone conversation
 *   (ConversationGone) ends failed, the one way out that isn't delivered or a next try. Paseo never refuses a resend by messageId (it
 *   only skips the timeline row; the provider runs the prompt again), so a blind resend arrives twice.
 * - The recipient is resolved when the envelope goes out (Channel.resolve), never at enqueue: an answer whose asker was
 *   archived reaches the workspace's agent, and a workspace no longer followed cancels it with a reason on the card.
 * - No polling: a timer exists only while a workspace has an item due, at the end of the quiet window (QUEUE_QUIET_MS
 *   after the newest item, at most QUEUE_CAP_MS after the first) or its retry time.
 * - Settled items leave the file once their record's mirror is written; the newest few stay for follow_queue_list.
 */
export type Target = { workspaceId: string | null; recipients: string[] };
export type Resolution = { target: Target } | { cancel: string } | { settled: "sent" | "cancelled"; reason?: string } | { defer: string };
/** One kind of message: where it goes now and how its record shows the item's state. */
export interface Channel {
  resolve(item: QueueItem): Promise<Resolution>;
  /** Writes the record's mirror of the item (Q answer delivery, brief delivery, batch state). Never throws to the queue. */
  project(item: QueueItem): Promise<void>;
  /**
   * Ride-along: when an answer goes to an idle agent, items of this kind that may join its envelope now (a pending
   * repair that only waits on its settle window). Called only for envelopes holding a `now` item.
   */
  companions?(key: string, target: Target): Promise<NewQueueItem[]>;
  /**
   * A send that may have left, now confirmed absent from the agent's chat, is about to go again with its stored text:
   * a reason here cancels it instead (a-task-message-rechecks-its-task, invariant 349: a task closed since the first
   * attempt). Not called when it arrived or its arrival is unknown.
   */
  beforeResend?(item: QueueItem): Promise<string | null>;
  /** Its messages begin alike, so where only words can show that one arrived, its whole text does, never its first line. */
  readonly wholeText?: true;
}
/** A send that left: who got it, and Paseo's receipt (0.17.2+; null before). */
export type Delivered = { to: string; receipt: DeliveryReceipt | null };
/** How messages reach Paseo. PaseoGateway in the worker; fakes in tests. */
export interface Courier {
  /** Sends to the first available recipient and returns it. DeliveryDeferred: nothing was sent. */
  deliverTo(target: Target, text: string, messageId: string, by?: string, images?: { data: string; mimeType: string }[], from?: string): Promise<string | Delivered>;
  /** Whether `messageId` is in the agent's chat since `since` (`marker`: the text to look for where ids aren't kept). Null: unknown. */
  arrived(agentId: string, messageId: string, since: string, marker: string, whole?: boolean): Promise<boolean | null>;
  /** Connect-only: whether Paseo answers, on the worker's one connection, without reading or waking any agent. */
  probe?(): Promise<boolean>;
}

export const QUEUE_FILE = "queue.json";
/** Why an uncertain item waits (Retrying's reason): the same words the card shows from the first unconfirmed send. */
export const UNKNOWN_REASON = "Paseo didn't confirm it";

/**
 * FOLLOW_UP_QUEUE_TIME_SCALE shrinks the retry ladder, for harness runs only. It counts only when the data dir is under
 * the OS temp dir (every harness root is a mkdtemp there; the same rule keeps agent-hooks out of real settings), so a
 * stray variable on a developer's machine never shortens a retry. Anything else, or an unusable value, is 1.
 */
export function queueTimeScale(directory: string, env: NodeJS.ProcessEnv = process.env, temp = tmpdir()): number {
  const value = Number(env.FOLLOW_UP_QUEUE_TIME_SCALE);
  if (!value || !(value > 0) || value >= 1) return 1;
  const r = relative(realpathNearest(temp), realpathNearest(directory));
  if (r === "" || r.startsWith("..") || isAbsolute(r)) return 1;
  return Math.max(0.001, value);
}

/**
 * FOLLOW_UP_HARNESS_RECEIPT: a Paseo 0.17.2+ receipt (JSON) every send reports, for rendering its wording on a harness
 * host older than 0.17.2. Like the time scale, it counts only when the data dir is under the OS temp dir.
 */
export function harnessReceipt(directory: string, env: NodeJS.ProcessEnv = process.env): DeliveryReceipt | null {
  if (!env.FOLLOW_UP_HARNESS_RECEIPT || queueTimeScale(directory, { FOLLOW_UP_QUEUE_TIME_SCALE: "0.5" }) === 1) return null;
  try { return deliveryReceipt(JSON.parse(env.FOLLOW_UP_HARNESS_RECEIPT)); } catch { return null; }
}

export class MessageQueue {
  timers: Timers = realTimers;
  now: () => number = Date.now;
  quietMs = QUEUE_QUIET_MS;
  capMs = QUEUE_CAP_MS;
  attemptMs = QUEUE_ATTEMPT_MS;
  /**
   * Harness only (FOLLOW_UP_QUEUE_TIME_SCALE, e.g. 0.01, honoured under the temp dir only: queueTimeScale): shrinks every retry wait and the attempt deadline, so a check
   * reaches Retrying and Failed in seconds. Unset (1) everywhere else.
   */
  scale: number;
  private items = new Map<string, QueueItem>();
  private recent: QueueItem[] = [];
  /** Hand-off keys already taken (`enqueueOnce`), newest last. */
  private handed: string[] = [];
  private migrations: string[] = [];
  private channels = new Map<QueueKind, Channel>();
  private lastEnqueue = new Map<string, number>();
  private armed = new Map<string, { handle: unknown; at: number }>();
  private draining = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private running = new Set<Promise<unknown>>();
  /** The outage probe: the queue's one timer for items waiting on Paseo (PASEO_UNREACHABLE), and when the outage began. */
  private probing: { handle: unknown; at: number } | null = null;
  private outageSince: number | null = null;
  private stopped = false;
  private loaded = false;
  readonly writer: WriteBehind<QueueFile>;
  /** Sends that went out (tests and the harness count them). */
  sends = 0;
  /** When a send to each agent last started (invariant 247: a cancel right after it is the send's, never a Stop). */
  private sentAt = new Map<string, number>();
  /** When Follow-up's last send to this agent started, or null (since this worker started). */
  lastSendTo(agentId: string): number | null { return this.sentAt.get(agentId) ?? null; }
  /** Called once a send's items settle as sent, with who got them (the worker marks the main agent's own use). */
  onSent?: (items: readonly QueueItem[], to: string | null, recovered?: boolean) => void;
  private images: QueueImages | null;
  constructor(readonly directory: string, private courier: Courier, o: { health?: WriteHealth; writeMs?: number; images?: QueueImages } = {}) {
    this.scale = queueTimeScale(directory);
    this.images = o.images ?? null;
    this.writer = new WriteBehind<QueueFile>({ path: join(directory, QUEUE_FILE), encode: v => JSON.stringify(writtenQueue(v)), forget: () => undefined /* read once, by start-up, with the lock held; nothing is saved before that */, delayMs: o.writeMs ?? 1_000, health: o.health });
  }

  register(kind: QueueKind, channel: Channel): void { this.channels.set(kind, channel); }

  /**
   * Reads queue.json. A send a reload interrupted is `uncertain`: its chat is read before anything is resent. A Failed
   * item whose target isn't gone (an older version gave up after the ladder of unknowns) goes back to checking, so no
   * message stays stopped short across an upgrade (a-queued-message-never-stops-short).
   */
  async load(): Promise<void> {
    let file: QueueFile = { version: 1, items: [], recent: [], handed: [], migrations: [] };
    try { file = readQueue(JSON.parse(await this.writer.read())); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[follow-up] queue.json unreadable, starting empty: ${error instanceof Error ? error.message : String(error)}`); }
    for (const item of file.items) {
      // A stopped task's wake an older version left waiting: nothing sends those any more.
      if (item.kind === "wake") continue;
      if (item.state === "sending") Object.assign(item, { state: "uncertain", reason: "Follow-up reloaded mid-send", nextAt: this.iso() });
      else if (item.state === "failed" && !item.gone && !item.stopped) Object.assign(item, item.envelope ? { state: "uncertain", reason: UNKNOWN_REASON, nextAt: this.iso() } : { state: "queued", reason: null, nextAt: this.iso() });
      this.items.set(item.id, item);
    }
    this.recent = file.recent; this.handed = file.handed; this.migrations = file.migrations; this.loaded = true;
  }
  migrated(name: string): boolean { return this.migrations.includes(name); }
  /** Moves items in once (upgrade): those already here are kept. Waits for the write, so the old copy may be dropped after. */
  async adopt(name: string, inputs: QueueItemInput[]): Promise<void> {
    for (const input of inputs) { const item = queueItemSchema.parse(input); if (!this.items.has(item.id)) this.items.set(item.id, item); }
    if (!this.migrations.includes(name)) this.migrations = [...this.migrations, name];
    await this.saveNow();
  }

  /** Worker start: everything due goes now (a send the worker was down for never waits out its ladder). */
  start(): void {
    const now = this.iso();
    for (const item of this.items.values()) if (item.state === "uncertain" || item.state === "queued" && item.nextAt) item.nextAt = now;
    for (const key of this.keys()) this.drainSoon(key);
  }
  /** The daemon connection came back: sends that never left go at once. */
  reconnected(): void {
    if (this.stopped) return;
    this.outageSince = null;
    if (this.probing) { this.timers.clear(this.probing.handle); this.probing = null; }
    const now = this.iso();
    for (const item of this.items.values()) if (item.state === "queued" && item.attempts > 0) item.nextAt = now;
    for (const key of this.keys()) this.arm(key);
  }

  /** Saves a new message (coalesced write) and arms its workspace's quiet window. An existing id is returned as it is. */
  enqueue(input: NewQueueItem): QueueItem {
    const existing = this.items.get(input.id);
    if (existing) {
      // The same message again (a double click): its new copies of the images aren't needed.
      const extra = (input.images ?? []).filter(r => !existing.images.some(e => e.id === r.id));
      if (extra.length && this.images) void this.images.remove(extra).catch(() => undefined);
      return existing;
    }
    const item = queueItemSchema.parse({ ...input, state: input.state ?? "queued", createdAt: input.createdAt ?? this.iso() });
    this.items.set(item.id, item);
    this.lastEnqueue.set(item.key, this.now());
    this.save();
    this.arm(item.key);
    return item;
  }
  /**
   * A message that got to its agent and was stopped before it ran (server/stopped-prompts.ts): kept as Failed, so its
   * row offers Resend, and the x hides it. Nothing sends it by itself. The same one again changes nothing.
   */
  async park(input: NewQueueItem): Promise<QueueItem> {
    const known = this.get(input.id);
    if (known) return known;
    const item = queueItemSchema.parse({ ...input, state: "failed", stopped: true, reason: STOPPED_REASON, nextAt: null, createdAt: input.createdAt ?? this.iso() });
    this.items.set(item.id, item);
    await this.project(item); this.save();
    return item;
  }
  /** Every image id a live item references: the worker's start sweeps the rest (ImageStore.sweep). */
  imageIds(): string[] { return [...this.items.values()].flatMap(i => i.images.map(r => r.id)); }
  /**
   * A hand-off from another durable store (Telegram inbound's batches, issue #998): `input` goes in once per
   * `handoff` key, whatever agent it's for (a recreated Assistant) and however long ago (the keys are kept apart from
   * `recent`). Every return, the first or a repeat, waits for queue.json to hold it: a failed write throws, so the
   * caller keeps its copy and tries again; a quiet return means the batch is on disk. False when the key was taken before.
   */
  /** When the oldest part of the message that goes out under this id was written. */
  writtenAt(messageId: string): string | undefined {
    return [...this.items.values()].filter(i => i.envelope?.messageId === messageId).map(i => i.createdAt).sort()[0];
  }
  async enqueueOnce(handoff: string, input: NewQueueItem): Promise<boolean> {
    const first = !this.handed.includes(handoff);
    if (first) {
      this.enqueue(input);
      this.handed = [...this.handed, handoff].slice(-QUEUE_HANDED);
    }
    await this.flush();
    return first;
  }
  /** The message a `handoff` key went in as, waiting or recently settled, saved by the time this answers; null when the key is new or its message is forgotten. */
  async taken(handoff: string, messageId: string): Promise<QueueItem | null> {
    const item = this.handed.includes(handoff) ? [...this.items.values(), ...this.recent].find(i => i.messageId === messageId) : undefined;
    if (item) await this.flush();
    return item ?? null;
  }
  /** The hand-off keys that start with this, oldest first: they outlive their items. */
  handedOff(prefix: string): string[] { return this.handed.filter(k => k.startsWith(prefix)); }
  get(id: string): QueueItem | null { return this.items.get(id) ?? this.recent.find(i => i.id === id) ?? null; }
  list(filter: { key?: string; agentId?: string } = {}): { items: QueueItem[]; recent: QueueItem[] } {
    const pick = (i: QueueItem) => (!filter.key || i.key === filter.key) && (!filter.agentId || i.to === filter.agentId || i.envelope?.to === filter.agentId || i.ref.agentId === filter.agentId);
    return { items: [...this.items.values()].filter(pick), recent: this.recent.filter(pick) };
  }

  /**
   * Retry (Failed) resends at once: the developer read the chat, so no arrival check. Try now (Queued, Retrying) moves
   * its time to now and keeps the check. Settled items can't be retried.
   */
  async retry(id: string): Promise<QueueItem> {
    const item = this.items.get(id);
    if (!item) throw new Error("That message is no longer queued: it was sent or cancelled.");
    if (item.state === "sending") return item;
    // A stopped message goes under an id of its own: the chat already has the one that never ran.
    if (item.state === "failed") Object.assign(item, { state: "queued", envelope: null, unknowns: 0, attempts: 0, reason: null, stopped: undefined });
    item.nextAt = this.iso();
    await this.project(item); this.save();
    this.drainSoon(item.key);
    return item;
  }
  /** What a deferred message waited for is over: it is due now, and its waits don't count as tries. */
  release(id: string): void {
    const item = this.items.get(id);
    if (item?.state !== "queued") return;
    Object.assign(item, { attempts: 0, nextAt: this.iso() });
    this.save(); this.drainSoon(item.key);
  }
  async cancel(id: string, reason: string): Promise<QueueItem> {
    const item = this.items.get(id);
    if (!item) throw new Error("That message is no longer queued: it was sent or cancelled.");
    if (item.state === "sending") throw new Error("That message is being sent right now; it can't be cancelled.");
    await this.settle(item, "cancelled", reason, null);
    return item;
  }
  /**
   * Takes a message out so that it certainly doesn't arrive: true only for one that never left (a-withdrawn-message-never-
   * arrives). False for one that left, is leaving, or may have left (`uncertain`: the chat decides).
   */
  async withdraw(id: string, reason: string): Promise<boolean> {
    const item = this.items.get(id);
    if (!item || item.state !== "queued" && item.state !== "failed") return false;
    await this.settle(item, "cancelled", reason, null);
    return true;
  }
  /** Still to be sent: not cancelled while its recipient was looked up. */
  private live(item: QueueItem): boolean { return this.items.get(item.id) === item && item.state !== "cancelled" && item.state !== "sent"; }

  /** Settles what is due now (tests, stop): a timer already due drains at once instead of waiting for its tick. */
  async idle(): Promise<void> {
    for (;;) {
      const now = this.now();
      for (const [key, { handle, at }] of [...this.armed]) if (at <= now) { this.timers.clear(handle); this.armed.delete(key); this.drainSoon(key); }
      if (!this.running.size && !this.draining.size) return;
      await Promise.allSettled([...this.running, ...this.draining.values()]);
    }
  }
  async flush(): Promise<void> { if (this.loaded) { this.writer.set(this.snapshot()); } await this.writer.flush(); }
  stop(): void { this.stopped = true; for (const { handle } of this.armed.values()) this.timers.clear(handle); this.armed.clear(); if (this.probing) this.timers.clear(this.probing.handle); this.probing = null; }

  // ---- the sender -------------------------------------------------------------------------------------------------

  private keys(): Set<string> { return new Set([...this.items.values()].map(i => i.key)); }
  private dueAt(item: QueueItem): number | null {
    if (item.state !== "queued" && item.state !== "uncertain") return null;
    if (this.outageSince !== null && this.waitsForPaseo(item)) return null;
    if (item.nextAt) return Date.parse(item.nextAt);
    const last = this.lastEnqueue.get(item.key);
    const created = Date.parse(item.createdAt);
    return last === undefined ? created : Math.min(last + this.quietMs, created + this.capMs);
  }
  /** One timer per workspace, only while it has something due. */
  private arm(key: string): void {
    if (this.stopped) return;
    const times = [...this.items.values()].filter(i => i.key === key).map(i => this.dueAt(i)).filter((t): t is number => t !== null);
    const current = this.armed.get(key);
    if (!times.length) { if (current) { this.timers.clear(current.handle); this.armed.delete(key); } return; }
    const at = Math.min(...times);
    if (current && current.at === at) return;
    if (current) this.timers.clear(current.handle);
    const handle = this.timers.set(() => { this.armed.delete(key); this.drainSoon(key); }, Math.max(0, at - this.now()));
    this.armed.set(key, { handle, at });
  }
  private drainSoon(key: string): void {
    if (this.stopped) return;
    if (this.draining.has(key)) { this.again.add(key); return; }
    const run = this.drain(key)
      .catch(error => console.warn(`[follow-up] queue drain failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { this.draining.delete(key); if (this.again.delete(key)) this.drainSoon(key); else this.arm(key); });
    this.draining.set(key, run);
  }
  /**
   * One workspace's due items: each resolves its recipient now; one that may have left is checked against the chat
   * first; the rest go out as one envelope per recipient (answers first, then repairs), with any repair that may ride
   * along (Channel.companions).
   */
  private async drain(key: string): Promise<void> {
    const now = this.now();
    const due = [...this.items.values()].filter(i => i.key === key && (this.dueAt(i) ?? Infinity) <= now);
    const ready: { item: QueueItem; target: Target }[] = [];
    for (const item of due) {
      if (this.stopped) return;
      const target = await this.prepare(item);
      if (target) ready.push({ item, target });
    }
    const groups = new Map<string, { items: QueueItem[]; target: Target }>();
    for (const { item, target } of ready) {
      // A part sent as another agent (the Assistant's forward) is its own envelope: Paseo names one sender per message.
      // An answer another agent gave is too: one message has one ledger sender, and beside the developer's part it would
      // count as theirs (a-card-answer-is-the-developers).
      // A slash command and a message sent again go out by themselves: parts beside "/compact" would be read as its words.
      const id = `${target.recipients.join(",")}|${item.from ?? ""}|${item.by?.startsWith("agent:") ? item.by : ""}${item.ref.alone ? `|${item.id}` : ""}`;
      const group = groups.get(id) ?? { items: [], target };
      group.items.push(item); groups.set(id, group);
    }
    for (const group of groups.values()) {
      if (this.stopped) return;
      if (group.items.some(i => i.priority === "now") && !group.items.some(i => i.from || i.ref.alone)) for (const [kind, channel] of this.channels) {
        if (!channel.companions) continue;
        for (const extra of await channel.companions(key, group.target).catch(() => [])) {
          if (group.items.some(i => i.id === extra.id)) continue;
          const item = this.items.get(extra.id) ?? queueItemSchema.parse({ ...extra, kind, createdAt: extra.createdAt ?? this.iso() });
          this.items.set(item.id, item);
          group.items.push(item);
        }
      }
      group.items.sort((x, y) => envelopeRank(x) - envelopeRank(y) || x.createdAt.localeCompare(y.createdAt));
      const items = group.items.filter(i => this.live(i));
      if (items.length) await this.send(items, group.target);
    }
  }
  /** Resolves one item. Returns where it goes, or null when it settled, was cancelled, waits, or arrived already. */
  private async prepare(item: QueueItem): Promise<Target | null> {
    const channel = this.channels.get(item.kind);
    if (!channel) return null;
    let r: Resolution;
    try { r = await channel.resolve(item); }
    catch (error) { r = { defer: error instanceof Error ? error.message : String(error) }; }
    if (!this.live(item)) return null;
    if ("settled" in r) { await this.settle(item, r.settled, r.reason ?? null, item.to); return null; }
    if ("cancel" in r) { await this.settle(item, "cancelled", r.cancel, null); return null; }
    if ("defer" in r) { await this.neverLeft(item, r.defer); return null; }
    if (item.state === "uncertain" && item.envelope) {
      const arrived = await this.check(item, r.target);
      if (arrived.found) {
        await this.settle(item, "sent", null, arrived.found);
        // Found in the chat after its send timed out: the listener hears it like a send confirmed at once.
        try { this.onSent?.([item], arrived.found, true); } catch { /* a listener never fails a send */ }
        return null;
      }
      if (arrived.unknown) {
        // An unknown isn't a no: check again on the ladder, its last step for as long as the chat can't tell. Never
        // failed here (a-queued-message-never-stops-short): only a gone target stops a message.
        Object.assign(item, { reason: UNKNOWN_REASON, nextAt: this.iso(ambiguousDelay(item.unknowns) * this.scale) });
        item.unknowns++;
        await this.project(item); this.save();
        return null;
      }
      // Confirmed absent: what the stored text asks may have closed since the first attempt.
      let why: string | null = null;
      try { why = await channel.beforeResend?.(item) ?? null; }
      catch (error) { await this.neverLeft(item, error instanceof Error ? error.message : String(error)); return null; }
      if (why) { await this.settle(item, "cancelled", why, null); return null; }
    }
    return r.target;
  }
  private async check(item: QueueItem, target: Target): Promise<{ found: string | null; unknown: boolean }> {
    const env = item.envelope!;
    // A forward's line differs by how it went (shorter under the Assistant's header): look for its words.
    const whole = !!this.channels.get(item.kind)?.wholeText;
    const marker = whole ? item.text.trim() : forwardMarker(item.text.split("\n")[0]!).slice(0, 200);
    // Every id it went out under: a resend under a fresh id (a refused one) mustn't hide that the first one landed.
    const ids = [...new Set([...item.sentIds, env.messageId])];
    // An earlier id went out before this envelope: read back to the item's start for it.
    const since = ids.length > 1 ? item.createdAt : env.at;
    let unknown = false;
    for (const agentId of env.to ? [env.to] : target.recipients) for (const id of ids) {
      const seen = await this.courier.arrived(agentId, id, since, marker, whole).catch(() => null);
      if (seen === true) return { found: agentId, unknown: false };
      if (seen === null) unknown = true;
    }
    return { found: null, unknown };
  }
  /**
   * One envelope: every part saved as `sending` under the envelope's messageId before Paseo hears of it, then one send.
   * A lone item keeps its own messageId; several share one derived from their ids (stableMessageId), so a resend after
   * the chat showed it missing is the same message again.
   */
  private async send(items: QueueItem[], target: Target): Promise<void> {
    const base = items.length === 1 ? items[0]!.messageId : stableMessageId(`envelope:${items.map(i => i.id).join("|")}`);
    // A messageId Paseo refused for good (a stuck receipt) is replaced by one derived from it, the same on every resend.
    const generation = Math.max(...items.map(i => i.generation));
    const messageId = generation ? stableMessageId(`${base}:${generation}`) : base;
    const at = this.iso();
    for (const item of items) Object.assign(item, { state: "sending", envelope: { messageId, to: null, at }, nextAt: null, sentIds: item.sentIds.includes(messageId) ? item.sentIds : [...item.sentIds, messageId].slice(-50) });
    await this.saveNow();
    for (const item of items) await this.project(item);
    if (this.stopped) return;
    const by = items.find(i => i.by === "developer")?.by ?? items.find(i => i.by)?.by;
    const from = items[0]?.from;
    // Every part's pasted images ride the envelope, read from their files for this send (a resend reads them again).
    const refs = items.flatMap(i => i.images);
    const images = refs.length && this.images ? await this.images.read(refs) : [];
    try {
      this.sends++;
      for (const r of target.recipients) this.sentAt.set(r, this.now());
      const sent = await withDeadline(this.courier.deliverTo(target, envelopeText(items.map(i => i.text)), messageId, by, images.length ? images : undefined, from), this.attemptMs * this.scale, "Paseo didn't confirm the message in time", this.timers);
      // A stopped worker writes nothing: the next one owns queue.json and reads this send back as uncertain.
      if (this.stopped) return;
      const { to, receipt: real } = typeof sent === "string" ? { to: sent, receipt: null } : sent;
      const receipt = real ?? harnessReceipt(this.directory);
      for (const item of items) { if (item.envelope) item.envelope.to = to; item.receipt = receipt; await this.settle(item, "sent", null, to); }
      try { this.onSent?.(items, to); } catch { /* a listener never fails a send */ }
    } catch (error) {
      if (this.stopped) return;
      for (const item of items) {
        if (error instanceof DeliveryDeferred) { item.envelope = null; await this.neverLeft(item, error.message); continue; }
        if (error instanceof ConversationGone) { Object.assign(item, { state: "failed", nextAt: null, gone: error.agentId, reason: GONE_REASON }); await this.project(item); continue; }
        // Each unconfirmed send climbs the same ladder as a check that can't tell, so an agent Paseo can't load yet
        // (every send times out, every check says it isn't there) is tried at 15 s, 1 min, 5 min, then every 15 min,
        // not every 15 s.
        Object.assign(item, { state: "uncertain", reason: UNKNOWN_REASON, nextAt: this.iso(ambiguousDelay(item.unknowns) * this.scale) });
        item.unknowns++;
        // Paseo refused this id for good: the resend (only after the chat shows it missing) goes under a fresh one.
        if (idRefused(error) && item.generation === generation) item.generation++;
        await this.project(item);
      }
      if (!(error instanceof DeliveryDeferred)) console.warn(`[follow-up] message to ${target.recipients.join(", ")} not confirmed: ${error instanceof Error ? error.message : String(error)}`);
      this.save();
    }
  }
  private async neverLeft(item: QueueItem, reason: string): Promise<void> {
    item.attempts++;
    const unreachable = reason === PASEO_UNREACHABLE && !item.envelope && !!this.courier.probe;
    if (unreachable && this.outageSince === null) {
      this.outageSince = this.now();
      // Once per outage: the tries after it are the probe's, and say nothing.
      console.warn("[follow-up] Paseo can't be reached: a message waits in the queue and goes when Paseo is back");
    }
    Object.assign(item, { state: item.envelope ? "uncertain" : "queued", reason, nextAt: this.iso(unreachable ? this.probeDelay() : neverLeftDelay(item.attempts) * this.scale) });
    await this.project(item); this.save();
    if (unreachable) this.armProbe();
  }

  // ---- the outage probe -------------------------------------------------------------------------------------------

  /** Waits on the probe, not the ladder: a send that never left because Paseo was unreachable. */
  private waitsForPaseo(item: QueueItem): boolean {
    return !!this.courier.probe && item.state === "queued" && item.reason === PASEO_UNREACHABLE && !item.envelope;
  }
  private probeDelay(): number {
    const long = this.outageSince !== null && this.now() - this.outageSince >= PROBE_BACKOFF_AFTER_MS * this.scale;
    return (long ? PROBE_SLOW_MS : PROBE_MS) * this.scale;
  }
  /** One timer while anything waits on Paseo; none otherwise. */
  private armProbe(): void {
    if (this.stopped || this.probing) return;
    if (![...this.items.values()].some(i => this.waitsForPaseo(i))) { this.outageSince = null; return; }
    const delay = this.probeDelay();
    const handle = this.timers.set(() => { const run = this.probe().catch(() => undefined).finally(() => this.running.delete(run)); this.running.add(run); }, delay);
    this.probing = { handle, at: this.now() + delay };
  }
  private async probe(): Promise<void> {
    this.probing = null;
    if (this.stopped) return;
    const waiting = [...this.items.values()].filter(i => this.waitsForPaseo(i));
    if (!waiting.length) { this.outageSince = null; return; }
    if (await this.courier.probe!().catch(() => false)) { this.reconnected(); return; }
    // Still down: the cards' "Next try at" moves to the next probe.
    const next = this.iso(this.probeDelay());
    for (const item of waiting) { item.nextAt = next; await this.project(item); }
    this.save();
    this.armProbe();
  }
  private async settle(item: QueueItem, state: "sent" | "cancelled", reason: string | null, to: string | null): Promise<void> {
    Object.assign(item, { state, reason, to, nextAt: null, settledAt: this.iso() });
    await this.project(item);
    this.items.delete(item.id);
    // Delivered or cancelled: its images are done with (a Failed item keeps them for Retry).
    if (item.images.length && this.images) await this.images.remove(item.images).catch(() => undefined);
    this.recent = [...this.recent.filter(i => i.id !== item.id), { ...item, text: "", images: [] }].slice(-QUEUE_RECENT);
    this.save();
    if (this.probing && ![...this.items.values()].some(i => this.waitsForPaseo(i))) { this.timers.clear(this.probing.handle); this.probing = null; this.outageSince = null; }
  }
  private async project(item: QueueItem): Promise<void> {
    await this.channels.get(item.kind)?.project(item).catch(error => console.warn(`[follow-up] couldn't update the ${item.kind} record: ${error instanceof Error ? error.message : String(error)}`));
  }
  private snapshot(): QueueFile { return { version: 1, items: [...this.items.values()].map(i => ({ ...i })), recent: this.recent, handed: this.handed, migrations: this.migrations }; }
  private save(): void { if (this.loaded) this.writer.set(this.snapshot()); }
  private async saveNow(): Promise<void> { this.writer.set(this.snapshot()); await this.writer.flush(); }
  private iso(delta = 0): string { return new Date(this.now() + delta).toISOString(); }
}

/**
 * The Needs-you entry (Workspace.undelivered) for a message with no card of its own (kind `message`): one that is
 * Failed, or still waiting MESSAGE_STUCK_MS (times the harness time scale) after it was queued. Null: it shows nothing (sent, cancelled, or not stuck yet).
 */
export function undeliveredEntry(item: QueueItem, now: number, agentTitle: string | null, since: string | null, scale = 1): NonNullable<Workspace["undelivered"]>[number] | null {
  const waiting = item.state === "queued" || item.state === "uncertain" || item.state === "sending";
  const stuck = item.state === "failed" || waiting && Date.parse(item.createdAt) + MESSAGE_STUCK_MS * scale <= now;
  if (!stuck || !item.ref.agentId) return null;
  return { id: item.id, agentId: item.ref.agentId, agentTitle, state: item.state === "failed" ? "failed" : "queued", reason: item.reason, since: since ?? new Date(now).toISOString(), ...(item.stopped ? { text: item.text.slice(0, 1_000) } : {}) };
}
