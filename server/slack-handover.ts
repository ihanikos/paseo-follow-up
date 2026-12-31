import { backoffMs } from "../shared/channel";
import { SLACK_PLUGIN, type SlackDelivery, type SlackHandoverAnswer, type SlackHandoverInput } from "../shared/slack-line";
import type { PluginCallResult } from "./call-plugin/index";
import type { SlackChannel } from "./slack";
import type { SlackInbound } from "./slack-inbound";
import { readBack } from "./slack-read-back";
import { isTs } from "./slack-ts";

/**
 * The line's side of a move to the Slack plugin and back (docs/channels.md#slack-moved). The plugin asks; this closes the
 * connection, writes the record, and answers with what the plugin needs to go on. Everything after that is the record's:
 * a move the plugin never confirmed ends by itself, and this line connects again.
 */
export const SLACK_IN = "follow.slack-in", CHAT_LABEL = "Follow-up's Assistant";
/** `take` comes within a moment, or never: the plugin was removed, or its move ran out of time. */
const TAKE_WAIT_MS = 30_000;
/** Messages still to be handled here that a move goes on with; with those handled already they fit `handledSchema`. */
const WAITING_MAX = 1000, SEEN_MAX = 2000;
const NOTHING: SlackHandoverAnswer = { has: false, app: null, team: null, given: null };

export type SlackHandoverOptions = {
  line: SlackChannel; inbound: () => Promise<SlackInbound>;
  call: (plugin: string, rpc: string, input: unknown, timeoutMs: number) => Promise<PluginCallResult>;
  /** A step was reached (tests stop the process here). */
  at?: (step: string) => void;
  now?: () => number; retryMs?: number; /** How long reading back waits for what the plugin handled. */ takeWaitMs?: number; log?: (line: string) => void;
};

export class SlackHandover {
  private queue: Promise<unknown> = Promise.resolve();
  private round = 0;
  private stopped = false;
  constructor(private readonly o: SlackHandoverOptions) {}
  /** Ends the wait for `take`. */
  private taken: (() => void) | null = null;
  stop(): void { this.stopped = true; this.round++; this.taken?.(); }

  answer(i: SlackHandoverInput): Promise<SlackHandoverAnswer> {
    const run = this.queue.then(() => this.answerOne(i));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async mine(): Promise<boolean> {
    const o = await this.o.line.ownership();
    return o.state === "none" || (o.state === "settled" && o.owner === "follow-up") || (o.state === "expired" && o.from === "follow-up");
  }

  private async answerOne(i: SlackHandoverInput): Promise<SlackHandoverAnswer> {
    const { line } = this.o;
    // It may have been installed or updated after this start, and never heard the offer.
    if (i.ask === "look") void this.offer().catch(() => undefined);
    if (i.ask === "done" || i.ask === "back") { line.look(); return NOTHING; }
    if (i.ask === "take") {
      await (await this.o.inbound()).adopt(i.handled);
      this.taken?.();
      line.look();
      return NOTHING;
    }
    const has = await line.holding();
    if (!has) return NOTHING;
    const known = { has: true, app: has.app, team: has.team, given: null };
    if (i.ask === "look") return await this.mine() ? known : NOTHING;
    if (i.to !== SLACK_PLUGIN) throw new Error("Follow-up gives its Slack app only to the Slack plugin.");
    // Asked again: its first answer got lost, and the trial it began still runs.
    const now = await line.ownership();
    let until = now.state === "trial" && now.owner === i.to ? now.until : null;
    if (until === null) {
      // It would choose Follow-up for a shared app later on, and those messages would reach nobody (`offer`).
      const able = await this.able();
      if (!able) throw new Error(able === null ? "Paseo for Slack didn't say whether it can take this app. Try again in a moment." : "Update Paseo for Slack first. Then it can take this app.");
      if (this.stopped || !await this.mine()) return NOTHING;
      if (line.socket.waiting().length > WAITING_MAX) throw new Error("Follow-up is still handling many Slack messages. Try again in a few minutes.");
      this.round++; // nothing is read back for a connection that is over
      until = await line.give(i.to, i.ms);
      this.o.at?.("gave");
    }
    const inbound = await this.o.inbound(); await inbound.lend();
    const handled = await inbound.handled();
    // Taken and not yet passed on: it goes on from here, so the plugin must not bring it again.
    const waiting = line.socket.waiting().map(e => String(e.payload?.event?.ts ?? "")).filter(isTs);
    const seen = handled.seen.filter(ts => !waiting.includes(ts));
    return { ...known, given: { directory: has.directory, until, bot: has.bot, name: has.name || null, person: has.user ? { user: has.user, dm: await inbound.dm() } : null,
      handled: { ...handled, seen: [...seen.slice(-(SEEN_MAX - waiting.length)), ...new Set(waiting)] }, chat: { rpc: SLACK_IN, label: CHAT_LABEL } } };
  }

  /** Connected with an owner record there. Returns once the gap is written down; it is read back meanwhile, and only then a move back is confirmed. */
  async connected(): Promise<void> {
    const round = ++this.round, inbound = await this.o.inbound();
    await inbound.gap();
    void this.readBack(round, inbound).catch(error => this.o.log?.(`slack: reading back stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  }
  private async readBack(round: number, inbound: SlackInbound): Promise<void> {
    const stopped = () => this.stopped || round !== this.round;
    for (let failures = 0, waited = false; !stopped();) {
      try {
        // Only what the plugin says it handled keeps those messages from being handled here once more.
        if (!waited && await inbound.lent()) await this.take();
        waited = true;
        const gap = stopped() ? null : await inbound.gap();
        if (!gap) break;
        const found = await this.o.line.withApi(api => readBack({ api, ...gap, known: ts => inbound.knowsMessage(ts), now: (this.o.now ?? Date.now)(), stopped, retryMs: this.o.retryMs }));
        if (stopped()) return;
        for (const m of found ?? []) await this.o.line.readBack(m, gap.dm);
        await inbound.caughtUp(gap.mark);
        break;
      } catch (error) {
        this.o.log?.(`slack: reading back failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        await new Promise<void>(resolve => { const t = setTimeout(resolve, backoffMs(++failures, { min: this.o.retryMs ?? 1_000, max: 60_000 })); (t as { unref?: () => void }).unref?.(); });
      }
    }
    if (stopped()) return;
    this.o.at?.("took");
    await this.o.line.confirm();
  }

  private take(): Promise<void> {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); if (this.taken === done) this.taken = null; resolve(); };
      const timer = setTimeout(done, this.o.takeWaitMs ?? TAKE_WAIT_MS); (timer as { unref?: () => void }).unref?.();
      this.taken = done;
    });
  }

  /** A message or a press the plugin passes on: saved once this returns. */
  async passedOn(d: SlackDelivery): Promise<{ saved: true }> {
    const got = await this.o.line.passedOn(d), inbound = await this.o.inbound();
    if ("press" in got) await inbound.press(got.press); else await inbound.message(got.message);
    return { saved: true };
  }

  /** Null: it didn't say. */
  private async able(): Promise<boolean | null> {
    const s = await this.o.call(SLACK_PLUGIN, "slack.status", { v: 1 }, 5_000);
    return s.status === "ok" ? (s.value as { shared?: unknown } | null)?.shared === true : null;
  }
  /**
   * Tells the plugin that Follow-up takes messages, so it can be chosen there. Only one that says it also writes down who has
   * an app that several people share: with an older one Follow-up would refuse those messages, and they would reach nobody.
   * A few tries: both may be starting.
   */
  offer(): Promise<void> { return this.offering ??= this.offerNow().finally(() => { this.offering = null; }); }
  private offering: Promise<void> | null = null;
  private async offerNow(): Promise<void> {
    for (let tries = 1; tries <= 4 && !this.stopped; tries++) {
      const able = await this.able();
      if (able === false) return;
      if (able && (await this.o.call(SLACK_PLUGIN, "slack.take", { v: 1, plugin: "follow-up", label: CHAT_LABEL, chat: SLACK_IN }, 5_000)).status === "ok") return;
      await new Promise<void>(resolve => { const t = setTimeout(resolve, backoffMs(tries, { min: this.o.retryMs ?? 5_000, max: 60_000 })); (t as { unref?: () => void }).unref?.(); });
    }
  }
}
