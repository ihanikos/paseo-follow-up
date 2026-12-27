import { DaemonConnectError, FIRST_OPEN_RETRY_MS, REOPEN_GAP_MS } from "./daemon";
/**
 * How often one workspace is asked about while Paseo answers but it can't be followed yet (Paseo doesn't list it, or a
 * read or write failed), before the engine's tick has it to itself: over three minutes, for a busy start.
 */
export const ANSWERED_TRIES = 20;
/**
 * a-missed-open-is-followed-later: workspaces whose agent opened while Paseo couldn't be read, so nothing could say
 * whether Follow-up follows them. Each is asked about again until Paseo answers, however late that is. The tick would
 * find them too, but the governor holds it while the machine is busy, as it is when Paseo has just started.
 */
export class MissedOpens {
  private missed = new Map<string, { follow: () => Promise<boolean>; answered: number }>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private tries = 0;
  private stopped = false;
  /** `heldFor`: how long the connection still refuses every try (`sharedDaemon`), in ms; 0 when one may go out. */
  constructor(private heldFor: () => number = () => 0) {}
  /** `follow` answers false while Paseo doesn't list the workspace or its agent. Only a DaemonConnectError means Paseo is away. */
  add(workspaceId: string, follow: () => Promise<boolean>): void {
    if (this.stopped) return;
    if (!this.missed.has(workspaceId)) this.missed.set(workspaceId, { follow, answered: 0 });
    this.tries = 0; this.schedule();
  }
  /** Paseo answers again: no need to wait for the timer, and what it can't say yet is asked again soon. */
  now(): void {
    if (this.stopped || !this.missed.size) return;
    if (this.running) { this.again = true; return; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null; this.tries = 0; void this.run();
  }
  stop(): void { this.stopped = true; this.missed.clear(); if (this.timer) clearTimeout(this.timer); this.timer = null; }
  /**
   * While a failed open holds the connection, the next try is when that hold ends: it backs off for everyone, and a
   * second back-off beside it asked just before the end and waited a whole step more. Otherwise a back-off of its own.
   */
  private schedule(): void {
    if (this.stopped || this.running || this.timer || !this.missed.size) return;
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, this.heldFor() || Math.min(REOPEN_GAP_MS, FIRST_OPEN_RETRY_MS * 2 ** this.tries++));
    this.timer.unref?.();
  }
  private async run(): Promise<void> {
    this.running = true;
    do {
      this.again = false;
      for (const [id, open] of [...this.missed]) {
        const result = await open.follow().catch((error: unknown) => error);
        if (result instanceof DaemonConnectError) break; // away for the others too
        // Any other failure is this workspace's own: the others get their turn.
        if (result === true || ++open.answered >= ANSWERED_TRIES) this.missed.delete(id);
      }
    } while (this.again && !this.stopped);
    this.running = false; this.schedule();
  }
}
