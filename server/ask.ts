import { createHash } from "node:crypto";
import {
  ASK, ASK_ITEMS_SYSTEM, ASK_PLAN_SYSTEM, askItemsPrompt, askItemsReplySchema, askPlanPrompt, askPlanReplySchema, askSeenPrompt, plainSays, validateCall, validateItems,
  type AskCall, type AskItem, type AskSeen,
} from "../shared/ask";
import type { ReadTool } from "../shared/brief-sources";
import { isIdInput, madeUpAddress, replyJson, runSteps, toStep, VALUE_GONE, type Clock, type PlanStep, type SourcePlan, type StepResult } from "../shared/source-plan";
import { isWriteShaped } from "../shared/source-hosts";
import type { AiJobs } from "./ai-jobs";
import type { SourceDirectory } from "./source-tools";

/** Changes when the server's read tools change, so a cached plan is dropped then. */
export const toolsHash = (tools: readonly ReadTool[]) =>
  createHash("sha256").update(JSON.stringify(tools.map(t => [t.name, t.props, t.required, t.params ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))).digest("hex").slice(0, 16);

export type AskPlan = SourcePlan;
export type AskResult = { at: string; items: AskItem[]; calls: AskCall[]; error: string | null; plan: AskPlan | null };
export type AskDeps = {
  tools: SourceDirectory;
  jobs: AiJobs;
  /** The model Ask runs on: the Summary's role (Settings → Agents), a fast one by default. */
  role: () => Promise<{ provider: string; model: string | null; thinking: string | null }>;
};

const oneLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);

type Call = (tool: string, args: Record<string, unknown>) => Promise<string>;
type AskOpts = { since: number; now: number; timeZone: string; plan: AskPlan | null; trigger: "developer" | "background" };

/**
 * One Ask of one server (docs/morning-brief.md#ask): run its saved steps while they're under a week old and the tools
 * are the same, else have the model plan them (`planSteps`). Every call is checked (validateCall) and runs through
 * `tool-read` (SourceDirectory.callTool, ASK.callTimeoutMs each); then one short call turns the replies into items,
 * checked too. A normal morning runs only the reads. When one that takes an id from another tool fails, the lookups run
 * again, and the read once more if that gave another id; an id that is gone is planned again, once. Never throws: a
 * failure is the result's one-line `error`.
 */
export async function askSource(d: AskDeps, server: string, opts: AskOpts): Promise<AskResult> {
  const at = new Date(opts.now).toISOString();
  const fail = (error: string, plan: AskPlan | null = null, calls: AskCall[] = []): AskResult => ({ at, items: [], calls, error, plan });
  try {
    // A tool whose name says it changes things is never offered, even when the server doesn't mark it.
    const tools = (await d.tools.serverTools(server)).filter(t => !isWriteShaped(t.name));
    if (!tools.length) return fail("Its server lists no read-only tools now.");
    const hash = toolsHash(tools);
    const role = await d.role();
    const job = { provider: role.provider, model: role.model ?? undefined, thinking: role.thinking, trigger: opts.trigger } as const;
    const clock: Clock = { since: opts.since, now: opts.now };
    // Every call, a lookup's and a saved step's too, is checked against the tools as they are now; the same call is made
    // once per ask, so running the steps again repeats only what changed.
    const made = new Map<string, Promise<string>>();
    const call: Call = async (tool, args) => {
      const v = validateCall(tools, { tool, args });
      if (!v.ok) throw new Error(v.error);
      const key = JSON.stringify(v.call);
      if (!made.has(key)) made.set(key, d.tools.callTool(server, v.call.tool, v.call.args, { reason: "morning brief ask", timeoutMs: ASK.callTimeoutMs, trigger: job.trigger }));
      return made.get(key)!;
    };
    let plan = opts.plan && opts.plan.hash === hash && opts.now - Date.parse(opts.plan.at) < ASK.planMs ? opts.plan : null;
    let reads: StepResult[] = [];
    if (plan) {
      let ran = await runSteps(plan.steps, { clock, lookups: false, call });
      const steps = plan.steps;
      if (ran.reads.some(r => r.error && steps[r.step].from?.some(f => "step" in f))) {
        const again = await runSteps(ran.steps, { clock, lookups: true, call });
        // A lookup that failed says nothing about the ids: keep the reads as they were.
        if (again.reads.length) ran = again;
      }
      plan = ran.reads.some(r => r.error === VALUE_GONE) ? null : { ...plan, steps: ran.steps };
      reads = ran.reads;
    }
    if (!plan) {
      const planned = await planSteps(d, server, tools, { ...opts, job, call });
      if (!planned.ok) return fail(planned.error);
      const ran = await runSteps(planned.steps, { clock, lookups: false, call });
      plan = { v: 2, at, hash, says: planned.says, steps: ran.steps };
      reads = ran.reads;
    }
    const calls = reads.map(r => ({ tool: r.tool, args: r.args }));
    if (!reads.length) return { at, items: [], calls: [], error: null, plan };
    const ok = reads.filter(r => !r.error);
    if (!ok.length) return fail(`Its reads didn't run: ${reads[0].error}`, plan, calls);
    const since = new Date(opts.since).toISOString();
    const r = await d.jobs.run({ name: "ask-items", outside: true, prompt: askItemsPrompt(server, ok.map(x => ({ call: { tool: x.tool, args: x.args }, reply: x.reply })), since, at), system: ASK_ITEMS_SYSTEM, schema: askItemsReplySchema, ...job, maxPromptChars: 24_000, maxOutputChars: 6_000, timeoutMs: 90_000 });
    if (!r.ok) return fail(r.reason === "model" ? r.error : `The model couldn't read the replies (${r.reason}).`, plan, calls);
    return { at, items: validateItems(r.value, ok.map(x => x.reply)), calls, error: null, plan };
  } catch (e) { return fail(oneLine(e)); }
}

const DAY_MS = 86_400_000;
type PlanJob = { provider: string; model: string | undefined; thinking: string | null; trigger: "developer" | "background" };
/**
 * The steps, planned: at most ASK.turns turns of the model, and one round of at most ASK.lookups calls it wants to see
 * the replies to (an id another tool gives). The model only names calls. Code finds where each value came from
 * (`toStep`), so an id that no reply holds and the tool itself doesn't offer is refused, with why, on its next turn.
 */
async function planSteps(d: AskDeps, server: string, tools: readonly ReadTool[], o: AskOpts & { job: PlanJob; call: Call }): Promise<{ ok: true; steps: PlanStep[]; says: string | null } | { ok: false; error: string }> {
  // Planned with a day between the two times, so which one a bare date means is never in doubt; run with the real ones.
  const clock: Clock = { now: o.now, since: Math.min(o.since, o.now - DAY_MS) };
  const base = askPlanPrompt(server, tools, new Date(clock.since).toISOString(), new Date(o.now).toISOString(), o.timeZone);
  const lookups: PlanStep[] = []; const replies: { step: number; reply: unknown }[] = []; const seen: AskSeen[] = [];
  let looked = false;
  /** Why the last answer couldn't be used, for the model, and the id it lacked, for the developer. */
  let note: string | null = null; let lacks: string | null = null;
  const refuse = (why: string, id: string | null = null) => { note ??= why; lacks ??= id; };
  const step = (use: PlanStep["use"], c: AskCall): PlanStep[] => {
    const v = validateCall(tools, c);
    if (!v.ok) {
      const t = tools.find(x => x.name === c.tool); const id = t?.required.find(r => !(r in c.args) && isIdInput(r));
      refuse(v.error, t && id ? `${t.name} needs ${id}` : null);
      return [];
    }
    const address = seen.length ? madeUpAddress(tools, v.call.args, seen.map(s => s.error ?? s.reply)) : null;
    if (address) { refuse(`${v.call.tool} was given an address that no reply has; copy one exactly or leave it out`); return []; }
    const s = toStep(use, tools.find(t => t.name === v.call.tool)!, tools, v.call.args, replies, clock);
    if (s.ok) return [s.step];
    refuse(`${v.call.tool}'s ${s.input} isn't in a reply you saw${looked ? "" : ", so look it up first"}`, `${v.call.tool} needs ${s.input}`);
    return [];
  };
  for (let turn = 1; turn <= ASK.turns; turn++) {
    const r = await d.jobs.run({ name: "ask-plan", outside: true, prompt: base + askSeenPrompt(seen, note, turn === ASK.turns), system: ASK_PLAN_SYSTEM, schema: askPlanReplySchema, ...o.job, maxPromptChars: 48_000, maxOutputChars: 4_000, timeoutMs: 90_000 });
    if (!r.ok) return { ok: false, error: r.reason === "model" ? r.error : `The model couldn't plan the reads (${r.reason}).` };
    const { look, says, missing } = r.value;
    const before: string | null = lacks; note = null; lacks = null;
    if (look.length && !looked && turn < ASK.turns) {
      const wanted = look.flatMap(c => step("lookup", c)).filter((s, i, all) => all.findIndex(x => same(x, s)) === i).slice(0, ASK.lookups);
      if (!wanted.length) continue;
      looked = true;
      const got = await Promise.all(wanted.map(s => o.call(s.tool, s.args).then(reply => ({ reply, error: null }), e => ({ reply: "", error: oneLine(e) }))));
      got.forEach((g, i) => {
        seen.push({ tool: wanted[i].tool, args: wanted[i].args, ...g });
        if (!g.error) { replies.push({ step: lookups.length, reply: replyJson(g.reply) }); lookups.push(wanted[i]); }
      });
      note = null; lacks = null;
      continue;
    }
    const reads = r.value.reads.flatMap(c => step("read", c)).filter((s, i, all) => all.findIndex(x => same(x, s)) === i).slice(0, ASK.calls);
    // Some reads would do, but one lacks an id it could still look up: ask once more before settling for the rest.
    if (reads.length && lacks && turn === 1) continue;
    if (reads.length) return { ok: true, says: plainSays(says), steps: withLookups(lookups, reads) };
    if (look.length) { const known = look.find(c => seen.some(s => same(s, c))); refuse(known ? `you already have ${known.tool}'s reply above` : "you already looked once, so choose from what you have"); lacks ??= before; continue; }
    const named = missing ? tools.find(t => t.name === missing.tool && t.props.includes(missing.input)) : undefined;
    if (named) { lacks = `${named.name} needs ${missing!.input}`; break; }
    // Nothing to read and nothing refused: no tool could answer. After a refusal it means the input is still missing.
    // A lookup that failed is why, though: that is the row's error, never an empty morning.
    if (!note && !before && !seen.some(s => s.error)) return { ok: true, steps: [], says: null };
    if (!note) { lacks = before; break; }
  }
  const failed = seen.find(s => s.error);
  if (lacks) return { ok: false, error: failed ? `${lacks}, and ${failed.tool}, which should give it, failed: ${failed.error}` : `${lacks}, and none of its other tools gave it.` };
  if (failed) return { ok: false, error: `${failed.tool} failed: ${failed.error}` };
  return { ok: false, error: `The model's reads were refused: ${note ?? "it named none"}.` };
}

const same = (a: AskCall, b: AskCall) => a.tool === b.tool && JSON.stringify(a.args) === JSON.stringify(b.args);
/** The reads after the lookups they take a value from; the others were only looked at. Lookups never use each other: there is one round. */
function withLookups(lookups: readonly PlanStep[], reads: readonly PlanStep[]): PlanStep[] {
  const kept = [...new Set(reads.flatMap(s => s.from ?? []).flatMap(f => "step" in f ? [f.step] : []))].sort((a, b) => a - b);
  return [...kept.map(i => lookups[i]), ...reads.map(s => s.from ? { ...s, from: s.from.map(f => "step" in f ? { ...f, step: kept.indexOf(f.step) } : f) } : s)];
}
