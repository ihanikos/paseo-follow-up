import { withSlackRetries, type SlackApi, type SlackHistoryMessage } from "./slack-api";
import { compareTs, msTs, tsMs } from "./slack-ts";

/**
 * What was written while this line wasn't connected (docs/channels.md#slack-moved). Only once the app has an owner record:
 * a move, there and back, leaves a gap that nothing else fills. The DM since `mark` is read, at most a day, with the
 * replies of its threads. Slack may deliver two messages the other way round, so it starts a little before `mark`; there,
 * an unknown message the app answered after it was handled, and stays out.
 */
export const DAY_MS = 24 * 60 * 60_000;
const OVERLAP_MS = 2 * 60_000, THREADS_READ = 20;

export type ReadBackOptions = {
  api: SlackApi; dm: string; mark: string; threads: readonly string[];
  /** Handled, or on its way: by its ts. */
  known: (ts: string) => Promise<boolean>;
  now: number; stopped: () => boolean; retryMs?: number;
};

/** The developer's messages nobody has seen, oldest first. Whose they are is checked where every message is (SlackChannel.handle). */
export async function readBack(o: ReadBackOptions): Promise<SlackHistoryMessage[]> {
  const ask = <T>(fn: () => Promise<T>) => withSlackRetries(fn, { minMs: o.retryMs, stopped: o.stopped });
  const oldest = msTs(Math.max(tsMs(o.mark) - OVERLAP_MS, o.now - DAY_MS));
  const found = new Map<string, SlackHistoryMessage>(), threads = new Map<string, SlackHistoryMessage[]>();
  const thread = async (root: string) => {
    if (threads.has(root) || o.stopped()) return;
    const all = await ask(() => o.api.replies({ channel: o.dm, ts: root, oldest }));
    threads.set(root, all);
    for (const m of all) if (compareTs(m.ts, oldest) > 0) found.set(m.ts, m);
  };
  for (const m of await ask(() => o.api.history({ channel: o.dm, oldest }))) { found.set(m.ts, m); if (m.reply_count) await thread(m.ts); }
  // A reply isn't in the DM's own list, and its first message may be older than the gap: the newest known threads are asked.
  for (const root of o.threads.slice(-THREADS_READ)) await thread(root);
  const out: SlackHistoryMessage[] = [];
  for (const m of [...found.values()].sort((a, b) => compareTs(a.ts, b.ts))) {
    if (m.bot_id || !m.user || await o.known(m.ts)) continue;
    if (compareTs(m.ts, o.mark) <= 0 && (threads.get(m.thread_ts ?? m.ts) ?? []).some(r => r.bot_id && compareTs(r.ts, m.ts) > 0)) continue;
    out.push(m);
  }
  return out;
}
