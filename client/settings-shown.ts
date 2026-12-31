import type { CompassChange, CompassSettings } from "../shared/compass";
import type { SourcesChange, SourcesView } from "../shared/brief-sources";
import { applyQueueChange, effectivePlan, type BriefSettingsView, type PlanChange, type QueueChange } from "../shared/morning-brief";
import { clockFor } from "../shared/linear-queue";
import { isOwnRepo } from "../shared/pr-workflow";
import type { PrWorkflowView, SetPrWorkflowInput } from "../shared/workflows";

/**
 * What a Settings copy shows on the click, before the write answers (`useOptimisticSetting`'s `apply`, invariant 1143):
 * the same fields the server writes for that change (tests/settings-shown.test.ts runs both). A change only the server
 * can work out (a new source, an edited one, a new workflow) is left as it was, and its button waits for the reply.
 */
type CompassCopy = { settings: Pick<CompassSettings, "sources" | "cadence" | "routing"> };
export function compassShown<V extends CompassCopy>(v: V, c: CompassChange): V {
  const s = v.settings; const on = c.source?.enabled;
  return { ...v, settings: { ...s, cadence: c.cadence ?? s.cadence, routing: { ...s.routing, ...c.routing },
    sources: on === undefined ? s.sources : s.sources.map(x => x.id === c.source!.id ? { ...x, enabled: on } : x) } };
}

export const inputsShown = (v: SourcesView, { on }: SourcesChange): SourcesView =>
  on ? { ...v, sources: v.sources.map(r => r.id in on ? { ...r, on: on[r.id]! } : r) } : v;

/** The clock moves with a zone or a workday; an automatic zone is the server's to name, so the old one stays until it answers. */
export function queueShown(v: BriefSettingsView, c: QueueChange): BriefSettingsView {
  const queue = applyQueueChange(v.queue, c);
  return { ...v, queue, clock: { ...clockFor(queue, v.clock.timeZone), zoneFrom: c.timeZone ? "setting" : v.clock.zoneFrom } };
}

/** A pasted link is checked by the server, so it waits for the reply. */
export function planShown(v: BriefSettingsView, c: PlanChange): BriefSettingsView {
  if (c.link) return v;
  const plan = { ...v.plan, mode: c.mode ?? v.plan.mode, replaceWhenNewer: c.replaceWhenNewer ?? v.plan.replaceWhenNewer };
  const use = effectivePlan({ plan: plan as never, found: plan.found, previous: plan.previous }, plan.env);
  return { ...v, plan: { ...plan, ...use, read: plan.read?.url === use.url ? plan.read : null } };
}

export function shippingShown(v: PrWorkflowView, i: SetPrWorkflowInput): PrWorkflowView {
  const rule = { ...v.rule, ...i.rule };
  // Setup's default is the shipping tool of the rule's workflow for other repositories.
  const edit = i.edit ?? (i.default && !i.repo ? { workflow: rule.other, ship: i.default } : null);
  const { workflow: edited, steps, ...fields } = edit ?? { workflow: null, steps: undefined };
  const workflows = v.workflows.map(w => w.id === edited ? { ...w, ...fields, ...(steps && { steps: { ...w.steps, ...steps } as Record<string, string> }) } : w);
  const repos = v.repos.map(r => {
    const mine = i.repo === r.repo; const back = isOwnRepo(r.repo, v.logins) ? "own" : "other";
    const from = mine && i.workflow !== undefined ? i.workflow === null ? back : "repo" : r.workflowFrom;
    const id = from !== "repo" ? rule[from] : mine && i.workflow || r.workflow;
    const w = workflows.find(x => x.id === id); if (!w) return r;
    // Setup's pick for one repository: the workflow it lands on is the server's to choose, its shipping tool is known.
    // One still out for another repository stays: its row differs from its workflow only until its reply.
    const out = !mine && id === r.workflow && r.setting !== v.workflows.find(x => x.id === id)?.ship;
    const picked = out || mine && i.setting !== undefined;
    const ship = out ? r.setting : picked ? i.setting ?? v.default : w.ship;
    return { ...r, workflow: id, workflowFrom: from, inherits: from !== "repo" && !picked, setting: ship, effective: ship === "auto" ? r.detected : ship,
      mergeMethod: w.mergeMethod, review: w.review, reviewFix: w.reviewFix, reviewComments: w.reviewComments,
      queueSetting: mine && i.mergeQueue !== undefined ? i.mergeQueue : r.queueSetting };
  });
  const other = workflows.find(w => w.id === rule.other) ?? { ship: v.default, reviewFix: v.reviewFix, reviewComments: v.reviewComments };
  return { ...v, rule, repos, default: other.ship, reviewFix: other.reviewFix, reviewComments: other.reviewComments, workflows: workflows.map(w => ({ ...w, repos: repos.filter(r => r.workflow === w.id).length })) };
}
