import { join } from "node:path";
import { hostsSeenSchema, seenKey, type HostsSeen } from "../shared/hosts-seen";
import { WriteBehind } from "./write-behind";

/**
 * the-hosts-card-updates-every-host-to-one-version (invariant 493). What the app last saw of every host's Follow-up
 * (`hosts-seen.json`): each host's version and its updater's state, handed to every copy by the Hosts card. Workers
 * never reach each other, so this is how `updates_status` names the other hosts, how `install_update { host }` knows
 * which host is this one, and how the card says an offline host's version "when last seen". Read once at start, kept in
 * memory, saved whole only when what it says changes (its times aside).
 */
let latest: HostsSeen | null = null;

/** The newest summary, synchronously (install_update's guard reads it). Null until the app has told this host. */
export const hostsSeenNow = (): HostsSeen | null => latest;

export class HostsSeenStore {
  private loaded: Promise<void> | null = null;
  private readonly path: string;
  /** an-ack-never-waits-on-the-disk: the app's hand-over is answered from memory and saved behind it. */
  readonly persist: WriteBehind<HostsSeen>;
  constructor(directory: string) { this.path = join(directory, "hosts-seen.json"); this.persist = new WriteBehind({ path: this.path, encode: v => JSON.stringify(v), forget: () => { latest = null; this.loaded = null; return this.load(); } }); }

  load(): Promise<void> {
    return this.loaded ??= this.persist.read().then(text => {
      const parsed = hostsSeenSchema.safeParse(JSON.parse(text));
      if (parsed.success) latest = parsed.data;
    }).catch(() => undefined);
  }

  async read(): Promise<HostsSeen | null> { await this.load(); return latest; }

  /** The app's hand-over: kept when it says something new (an idle page re-sending the same summary writes nothing). */
  async set(next: HostsSeen): Promise<void> {
    await this.load();
    if (latest && seenKey(latest) === seenKey(next)) { latest = { ...latest, at: next.at }; return; }
    latest = next; this.persist.set(next);
  }
  flush(): Promise<void> { return this.persist.flush(); }

  /** Tests only. */
  static reset(): void { latest = null; }
}
