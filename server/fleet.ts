import { cacheAge } from "../shared/cache-age";
import { untilLock, type BeforeLock } from "./write-behind";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { lazySchema } from "../shared/lazy-schema";
import { assistantStart } from "../shared/errors";
import { fleetRecordSchema, OUTBOX_MAX, outboxItemSchema, RETIRED_LINE_MS, retiredLine, runsOneHostJobs, splitOutbox, withHostRows, type FleetRecord, type HostRows, type OutboxEnd, type OutboxItem } from "../shared/assistant-host";
import type { WorkstreamRow } from "../shared/overseer";
import { backoffMs } from "../shared/channel";
import { jsonIfThere, NotRead } from "./kept-file";
import { atomic } from "./overseer";

/** How old the saved copy of another host's rows may get before an unchanged hand-over still rewrites it. */
const ROWS_SAVE_MS = 10 * 60_000;

/**
 * one-assistant-on-one-host (invariant 478). What the app told this worker about the fleet (`fleet.json`): which host
 * the Assistant lives on and which host this is. The worker never learns it any other way (workers can't reach each
 * other), so with no record it runs everything, as before. Also kept here: the other hosts' rows the app carries to
 * the Assistant's host (`fleet-rows.json`) and the Assistant's sends queued for another host (in `fleet.json`).
 */
const fileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  record: fleetRecordSchema.nullable(),
  retired: z.object({ at: z.number(), for: z.string(), forLabel: z.string() }).nullable(),
  outbox: z.array(outboxItemSchema),
  expired: z.array(outboxItemSchema),
}));
type FleetFile = z.infer<typeof fileSchema>;
const EMPTY: FleetFile = { version: 1, record: null, retired: null, outbox: [], expired: [] };
const rowsSchema = lazySchema(() => z.object({ version: z.literal(1), hosts: z.array(z.object({ hostId: z.string(), label: z.string(), at: z.number(), rows: z.array(z.object({ workspaceId: z.string() }).passthrough()) })) }));
/** Expired sends kept for the Assistant to read back, newest first. */
const EXPIRED_KEEP = 20;

export class FleetStore {
  private file: FleetFile = EMPTY;
  private rows: HostRows[] = [];
  private rowsSavedAt = 0;
  private loaded: Promise<void> | null = null;
  /** Writes go one after another and never hold a reply (an-ack-never-waits-on-the-disk). */
  private writing: Promise<void> = Promise.resolve();
  /** Told of each item that left the outbox, once the file says so: what it does then can't meet the same item again. */
  onEnd: ((item: OutboxItem, end: OutboxEnd) => Promise<void>) | null = null;
  private lock: BeforeLock;
  constructor(private d: { directory: string; now?: () => number; retryMs?: number }) { this.lock = untilLock(d.directory, () => { this.loaded = null; return this.load(); }); }
  private now() { return this.d.now?.() ?? Date.now(); }
  private get path() { return join(this.d.directory, "fleet.json"); }
  private get rowsPath() { return join(this.d.directory, "fleet-rows.json"); }

  load(): Promise<void> {
    if (this.loaded) return this.loaded;
    let mine: Promise<void> | null = null;
    mine = this.lock.reading((async () => {
      try {
        const file = fileSchema.safeParse(await jsonIfThere(this.path));
        this.file = file.success ? file.data : EMPTY; this.unread = null; this.tries = 0;
      } catch (error) { if (this.loaded === mine) this.loaded = null; this.readLater(error as NotRead); }
      // The app hands these over every minute, so a failed read only leaves them as they are until then.
      const rows = await jsonIfThere(this.rowsPath).then(v => rowsSchema.safeParse(v), () => null);
      if (rows) this.rows = rows.success ? rows.data.hosts as HostRows[] : [];
    })());
    return this.loaded = mine;
  }
  /**
   * fleet.json couldn't be read (a-failed-read-is-not-nothing), so what the app said isn't known now. Until it is, this
   * host doesn't take itself for the Assistant's, and nothing is handed out, dropped or saved over it.
   */
  private unread: NotRead | null = null;
  private tries = 0;
  private again: ReturnType<typeof setTimeout> | null = null;
  private readLater(error: NotRead): void {
    this.unread = error;
    if (this.again) return;
    const wait = backoffMs(++this.tries, { min: this.d.retryMs ?? 5_000, max: 60_000 });
    console.warn(`[follow-up] ${error.message}; retrying in ${Math.round(wait / 1000)} s`);
    this.again = setTimeout(() => { this.again = null; if (this.unread) void this.load(); }, wait);
    this.again.unref?.();
  }
  /** `load` for whoever acts on what it says: throws while it can't be read. */
  async known(): Promise<void> { await this.load(); if (this.unread) throw this.unread; }
  /** The last write of fleet.json failed, so the file is behind. */
  private behind = false;
  private save() { this.lock.check(); const value = this.file; this.writing = this.writing.then(() => atomic(this.path, value)).then(() => { this.behind = false; }, error => { this.behind = true; console.warn(`[follow-up] fleet.json: ${String((error as Error)?.message ?? error)}`); }); }
  private saveRows() { this.lock.check(); const value = { version: 1 as const, hosts: this.rows }; this.writing = this.writing.then(() => atomic(this.rowsPath, value)).catch(() => undefined); }
  /** Refused or a day old, and fleet.json doesn't say yet that they left. Memory only: after a restart the file still queues them, and they end again. */
  private owed: { item: OutboxItem; end: OutboxEnd }[] = [];
  private async ended(items: readonly OutboxItem[], end: (item: OutboxItem) => OutboxEnd): Promise<void> {
    if (!this.onEnd || !items.length) return;
    const all = items.map(item => ({ item, end: end(item) }));
    this.owed.push(...all.filter(e => !e.end.ok));
    await this.flush();
    // One that started gives nothing back, so it doesn't wait for a disk that says no.
    for (const e of all) if (e.end.ok) await this.onEnd(e.item, e.end);
    await this.settle();
  }
  /** Tells of the owed ends once a save worked: what a start used up comes back only when no restart can hand it over again. */
  private async settle(): Promise<void> {
    await this.flush();
    if (this.behind || !this.onEnd) return;
    for (const e of this.owed.splice(0)) await this.onEnd(e.item, e.end);
  }
  /** Waits for writes in flight (stop, tests). */
  flush(): Promise<void> { return this.writing; }

  record(): FleetRecord | null { return this.file.record; }
  /** The same for a start that may name its host: while the hosts can't be read, a named one throws and never reads as this one. */
  recordFor(host: string | undefined): FleetRecord | null { if (host?.trim() && this.unread) throw this.unread; return this.file.record; }
  /** Whether this worker runs the one-host jobs (the Assistant, the brief, Compass, the ranker, PR statistics). */
  runsHere(): boolean { return !this.unread && runsOneHostJobs(this.file.record); }
  /** The host the Assistant lives on when that isn't this one, by its label. Throws while that isn't known. */
  elsewhere(): string | null {
    if (this.unread) throw this.unread;
    return this.runsHere() ? null : this.file.record?.assistantLabel || this.file.record?.assistantHost || null;
  }
  /** Whether two hosts or more share Follow-up, as the app last said. */
  multiHost(): boolean { return (this.file.record?.hosts.length ?? 0) > 1; }

  /** The app's choice. Returns whether this host runs the one-host jobs now. */
  async set(record: FleetRecord): Promise<{ runsHere: boolean; changed: boolean }> {
    await this.known();
    const was = this.file.record;
    const changed = !was || was.assistantHost !== record.assistantHost || was.here !== record.here;
    this.file = { ...this.file, record };
    // This host is the Assistant's again: it no longer covers for nobody, so its rows from the others restart clean.
    if (runsOneHostJobs(record) && was && !runsOneHostJobs(was)) this.file = { ...this.file, retired: null };
    if (!runsOneHostJobs(record)) { this.rows = []; this.saveRows(); }
    this.save();
    return { runsHere: runsOneHostJobs(record), changed };
  }
  /** This host's Assistant stepped aside for `record.assistantHost`'s. */
  async noteRetired(record: FleetRecord): Promise<void> {
    await this.known();
    this.file = { ...this.file, retired: { at: this.now(), for: record.assistantHost, forLabel: record.assistantLabel } };
    this.save();
  }
  retired(): FleetFile["retired"] { return this.file.retired; }
  /** The one line after two Assistants met, while it is fresh (`RETIRED_LINE_MS`); `stopped` is this host's label. */
  retiredLine(stopped: string): string | null {
    const r = this.file.retired;
    return r && cacheAge(this.now(), r.at) < RETIRED_LINE_MS ? retiredLine(stopped, r.forLabel) : null;
  }

  // ---------- the courier ----------

  /** The other hosts' rows, handed over by the app; a host it no longer lists is dropped. */
  async setRows(hosts: HostRows[]): Promise<void> {
    await this.known();
    const here = this.file.record?.here;
    const next = hosts.filter(h => h.hostId !== here);
    // A write that changes nothing isn't a write: the courier hands the same rows over every minute, so the file is
    // rewritten only when a host's rows change, or its saved reading is older than ROWS_SAVE_MS (so `asOf` stays true
    // across a restart within that bound).
    const rowsOf = (list: readonly HostRows[]) => JSON.stringify(list.map(h => [h.hostId, h.label, h.rows]));
    const stale = cacheAge(this.now(), this.rowsSavedAt) > ROWS_SAVE_MS;
    const changed = rowsOf(next) !== rowsOf(this.rows);
    this.rows = next;
    if (changed || stale) { this.saveRows(); this.rowsSavedAt = this.now(); }
  }
  hostRows(): readonly HostRows[] { return this.rows; }
  /** This host's rows and every other host's, each named with its host (one host: this host's, unchanged). */
  merged(own: readonly WorkstreamRow[]): WorkstreamRow[] {
    const label = this.multiHost() ? this.file.record?.hosts.find(h => h.id === this.file.record?.here)?.label ?? null : null;
    return withHostRows(own, this.rows, label);
  }
  /** The host that owns a workspace or agent per the rows the app handed over, or null when it's this host's or unknown. */
  hostOfAgent(agentId: string): HostRows | null { return this.rows.find(h => h.rows.some(r => r.agentId === agentId)) ?? null; }

  /** A send for an agent on another host: kept until the app delivers it through that host's copy. */
  async queue(host: { hostId: string; label: string }, agentId: string, text: string, by?: "developer"): Promise<OutboxItem> {
    await this.known();
    if (this.file.outbox.length >= OUTBOX_MAX) throw new Error(`${OUTBOX_MAX} sends already wait for other hosts; open ${host.label} so they go, then send again.`);
    const item: OutboxItem = { id: randomUUID(), hostId: host.hostId, hostLabel: host.label, agentId, text, at: this.now(), ...(by ? { by } : {}) };
    this.file = { ...this.file, outbox: [...this.file.outbox, item] };
    this.save();
    return item;
  }
  /**
   * A dispatch for another host (dispatch-starts-on-the-chosen-host, invariant 505): kept until the app starts it
   * through that host's own copy. Same cap and day-long expiry as a send.
   */
  async queueDispatch(host: { hostId: string; label: string }, input: NonNullable<OutboxItem["dispatch"]>, text: string, start?: OutboxItem["start"]): Promise<OutboxItem> {
    await this.known();
    if (this.file.outbox.length >= OUTBOX_MAX) throw new Error(`${OUTBOX_MAX} items already wait for other hosts; open ${host.label} so they go, then try again.`);
    // `start`: the Assistant made it. The id says so to that host, since an older copy refuses a field it doesn't know.
    const item: OutboxItem = { id: start ? assistantStart(randomUUID()) : randomUUID(), hostId: host.hostId, hostLabel: host.label, agentId: "", text, at: this.now(), dispatch: input, ...(start ? { start } : {}) };
    this.file = { ...this.file, outbox: [...this.file.outbox, item] };
    this.save();
    return item;
  }
  /** What the app should deliver now; items older than a day move to `expired` instead (edge 34). */
  async due(): Promise<OutboxItem[]> {
    await this.known();
    if (this.owed.length) { if (this.behind) this.save(); await this.settle(); }
    const { due, expired } = splitOutbox(this.file.outbox, this.now());
    if (expired.length) { this.file = { ...this.file, outbox: due, expired: [...expired, ...this.file.expired].slice(0, EXPIRED_KEEP) }; this.save(); await this.ended(expired, () => ({ ok: false, error: null })); }
    return due;
  }
  async ack(delivered: readonly string[], failed: readonly { id: string; error: string }[] = [], trying: readonly string[] = []): Promise<void> {
    await this.known();
    if (trying.length) {
      // It ended meanwhile, so what it used up may count again: a device that still holds it must not start it.
      if (!trying.every(id => this.file.outbox.some(i => i.id === id))) throw new Error("This left the queue meanwhile, so it doesn't go out any more.");
      if (this.behind || this.file.outbox.some(i => trying.includes(i.id) && !i.tried)) { this.file = { ...this.file, outbox: this.file.outbox.map(i => trying.includes(i.id) ? { ...i, tried: true } : i) }; this.save(); }
      // Also when another device said so first: its write may still be on its way.
      await this.flush();
      if (this.behind) throw new Error("This host couldn't save that it hands this over, so it doesn't go out now.");
    }
    const gone = new Set([...delivered, ...failed.map(f => f.id)]);
    if (!gone.size) return;
    const out = this.file.outbox.filter(i => gone.has(i.id)), why = new Map(failed.map(f => [f.id, f.error])), dropped = out.filter(i => why.has(i.id));
    this.file = { ...this.file, outbox: this.file.outbox.filter(i => !gone.has(i.id)), expired: [...dropped, ...this.file.expired].slice(0, EXPIRED_KEEP) };
    this.save();
    await this.ended(out, i => why.has(i.id) ? { ok: false, error: why.get(i.id)! } : { ok: true });
  }
  outbox(): readonly OutboxItem[] { return this.file.outbox; }
  expired(): readonly OutboxItem[] { return this.file.expired; }
}
