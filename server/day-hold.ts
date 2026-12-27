import { join } from "node:path";
import { z } from "zod";
import { heldSentence, JOB_LABEL, type AiHold, type JobId } from "../shared/activity-page";
import { resetLabel } from "../shared/usage";
import type { Hold } from "./ai-jobs";
import { JsonFileStore } from "./json-file-store";

/**
 * A hold of background AI work that lasts a day is said (a-day-long-hold-is-said): in the Activity page's Right now,
 * on Home's dot, and once to the Assistant. A short one is normal and stays on the row it holds. Only a hold by an
 * account's limit counts; the hour's own budget comes back within the hour. Checked on the summaries loop's ten-minute
 * pass: it asks `AiJobs.hold`, which reads the usage Follow-up already keeps, and never a model.
 */
export const LONG_HOLD_MS = 24 * 3_600_000;
/** `models`: every one of the provider's that this limit holds, so no two holds share one. */
const kept = z.object({ provider: z.string(), models: z.array(z.string().nullable()).min(1), since: z.number(), why: z.string(), until: z.string(), /** `until` is only when to ask again (Hold): it passing lets nothing run. */ retry: z.boolean(), told: z.boolean() });
type Kept = z.infer<typeof kept>;
const fileSchema = z.object({ v: z.literal(1), holds: z.array(kept) });
type Job = { provider: string; model: string | null };
/** An agent, and which of the Activity page's jobs run on it. */
export type UsedAgent = Job & { jobs: JobId[] };

/**
 * What the background work that is on runs on: Summaries, the sources' notes and asks on one role, AI priority on its own.
 * `oneHost`: whether the one-host jobs run here (one-assistant-on-one-host); on another host only Summaries does.
 */
export async function agentsUsed(on: { summaries: boolean; compass: boolean; asks: boolean; ranker: boolean; oneHost: boolean }, role: (role: "about" | "ranker") => Promise<Job>): Promise<UsedAgent[]> {
  const about: JobId[] = [...(on.summaries ? ["summaries" as const] : []), ...(on.oneHost && on.compass ? ["compass" as const] : []), ...(on.oneHost && on.asks ? ["morning" as const] : [])];
  const out: UsedAgent[] = [];
  for (const [id, jobs] of [["about", about], ["ranker", on.oneHost && on.ranker ? ["ranker"] : []]] as ["about" | "ranker", JobId[]][]) if (jobs.length) { const { provider, model } = await role(id); out.push({ provider, model, jobs }); }
  return out;
}

export class DayHoldStore extends JsonFileStore<z.infer<typeof fileSchema>> {
  constructor(directory: string) { super({ path: join(directory, "ai-holds.json"), schema: fileSchema, empty: () => ({ v: 1, holds: [] }) }); }
}

export class DayHolds {
  private holds: readonly (Kept & { jobs: JobId[] })[] = [];
  private shown = false;
  constructor(private d: {
    store: DayHoldStore;
    /** What background work that is on runs on now; none: nothing is asked. */
    used: () => Promise<UsedAgent[]>;
    hold: (job: Job) => Promise<Hold | null>;
    /** One notice to the Assistant, once per key. Throws while there is none. */
    tell: (text: string, key: string) => Promise<void>;
    timeZone: () => Promise<string>;
    /** A day-long hold shows now, or none does any more: Home's dot. */
    onChange: () => void;
    now?: () => number;
  }) {}
  private now() { return (this.d.now ?? Date.now)(); }

  async check(): Promise<void> {
    const before = (await this.d.store.read()).holds, next: (Kept & { jobs: JobId[] })[] = [];
    for (const { jobs, ...job } of await this.d.used()) {
      const hold = await this.d.hold(job), now = this.now();
      // The same limit, whatever model asks. One whose time has passed let work run, so a hold after it is a new one.
      const was = before.find(k => k.provider === job.provider && (k.retry || Date.parse(k.until) > now) && (k.models.includes(job.model) || k.until === hold?.until));
      // The hour's own budget answers first, so it says nothing about the account: what was known stands; with no reset known, it asks again when the budget is back.
      const is = hold?.reason === "usage" ? { provider: job.provider, models: [job.model], since: was?.since ?? now, why: hold.why, until: hold.until, retry: !!hold.retry, told: was?.told ?? false } : hold && was ? { ...was, models: [job.model], ...(was.retry ? { until: hold.until } : {}) } : null;
      const same = is && next.find(k => k.provider === is.provider && (k.until === is.until || k.retry && is.retry && k.why === is.why));
      // Two that end up behind one limit are one from then on: the older start, and what was told stays told.
      if (is && same) Object.assign(same, { jobs: [...new Set([...same.jobs, ...jobs])], models: [...new Set([...same.models, ...is.models])], since: Math.min(same.since, is.since), told: same.told || is.told });
      else if (is) next.push({ ...is, jobs });
    }
    this.holds = next;
    const shows = this.long().length > 0;
    if (shows !== this.shown) { this.shown = shows; this.d.onChange(); }
    for (const k of next) if (!k.told && this.lasted(k)) k.told = await this.tell(k).then(() => true, () => false);
    await this.d.store.mutate(f => { f.holds = next.map(({ jobs: _, ...k }) => k); });
  }
  /** The holds that have lasted a day, as the last check found them. */
  long(): AiHold[] { return this.holds.filter(k => this.lasted(k) && Date.parse(k.until) > this.now()).map(({ since, why, until, retry, jobs }) => ({ since, why, until, retry, jobs })); }
  private lasted(k: Kept) { return this.now() - k.since >= LONG_HOLD_MS; }
  private async tell(k: Kept & { jobs: JobId[] }): Promise<void> {
    const now = this.now(), timeZone = await this.d.timeZone();
    await this.d.tell(`[Follow-up] Background AI work (${k.jobs.map(id => JOB_LABEL[id]).join(", ")}) has waited since ${resetLabel(new Date(k.since).toISOString(), now, timeZone)}. ${heldSentence(k, now, timeZone)} `
      + `What they ask for themselves still runs. Tell the developer once, in one or two short sentences: what waits, ${k.retry ? "that no reset time is known" : "until when"}, and that they can pick another agent for it in Settings → Agents. Change nothing yourself.`, `ai-hold:${k.provider}:${k.models[0] ?? ""}:${k.since}`);
  }
}
