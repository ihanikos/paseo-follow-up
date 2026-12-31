import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isTimeZone } from "../shared/inbox";
import { WriteBehind } from "./write-behind";

/**
 * The developer's IANA zone as their device last reported it (`follow.client-time-zone`, client-time-zone.json): an
 * agent's "tonight"/"tomorrow", the morning brief and the weekly review run on it, not on this host's clock (often
 * UTC). Read back at start, so a restarted worker has it before any app connects. The last report wins.
 * an-ack-never-waits-on-the-disk: the report is answered from memory and saved behind the reply.
 */
export class DeviceZoneStore {
  value: string | null;
  readonly persist: WriteBehind<string>;
  constructor(directory: string) {
    const path = join(directory, "client-time-zone.json");
    const read = () => { try { const z = JSON.parse(readFileSync(path, "utf8")).timeZone; return isTimeZone(z) ? z : null; } catch { return null; } };
    this.value = read();
    this.persist = new WriteBehind({ path, encode: timeZone => JSON.stringify({ timeZone }), forget: () => { this.value = read(); } });
  }
  /** False for a name this host doesn't know. Before the lock even the zone it has is refused, so the device reports it again: the previous worker may save another. */
  set(timeZone: string): boolean {
    if (!isTimeZone(timeZone)) return false;
    this.persist.check();
    if (timeZone !== this.value) { this.value = timeZone; this.persist.set(timeZone); }
    return true;
  }
  flush(): Promise<void> { return this.persist.flush(); }
}
