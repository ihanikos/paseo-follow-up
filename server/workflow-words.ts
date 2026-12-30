import { createHash } from "node:crypto";
import { andList } from "../shared/dispatch";
import { PR_WORKFLOW_LABELS } from "../shared/pr-workflow";
import { SETTABLE_STEPS, stepAllowed, STEP_CAN, type SettableStep, type StepSettings } from "../shared/pr-steps";
import { repoKey } from "../shared/reviewers";
import { workflowInput } from "./saved-parts";
import { applyChange, copyWith, findWorkflow, sameSettings, workflowById, workflowFor, type PrWorkflowConfig, type SetPrWorkflowInput, type Workflow, type WorkflowSettings } from "../shared/workflows";

/**
 * What a change of how pull requests ship does, in words, for a press on the Assistant's card (a-press-runs-any-plan,
 * server/card-acts.ts): worked out from the saved workflows before and after it, never from a workflow's name. What lets
 * agents merge or post by themselves is said first, in plain words. `exact` is all of what would be so afterwards.
 */
export type Workflows = { config: PrWorkflowConfig; logins: readonly string[] };
type Place = { name: string; was: Record<string, unknown>; now: Record<string, unknown> };

const comments = { reply: "agents reply and close review threads on GitHub by themselves", prepare: "agents prepare their replies, and you send them", fix: "agents only push the fix, and people write the comments", off: "agents are sent no review comments" } as const;
const words: Record<Exclude<keyof WorkflowSettings, "steps">, (v: any) => string> = {
  review: v => v === "none" ? "agents merge their own pull requests" : "a person reviews and merges",
  reviewComments: (v: keyof typeof comments) => comments[v],
  mergeMethod: v => v ?? "the repository's own",
  ship: (v: keyof typeof PR_WORKFLOW_LABELS) => PR_WORKFLOW_LABELS[v].label,
  reviewFix: v => v.kind === "command" ? v.command : "Follow-up's own steps",
};
const FIELDS: readonly [Exclude<keyof WorkflowSettings, "steps">, string][] = [["review", "Review"], ["reviewComments", "Review comments"], ["mergeMethod", "Merge method"], ["ship", "Shipping tool"], ["reviewFix", "Review fixes"]];
/** Review comments as it works: with "reply", who sends them is the step `reply`'s. */
const commentsOf = (w: Workflow): keyof typeof comments => w.reviewComments === "reply" && !stepAllowed(w, "reply") ? "prepare" : w.reviewComments;
/** The same for a switch of Settings, which can hold two steps. */
export const SWITCH_CAN: typeof STEP_CAN = { ...STEP_CAN, ready: "mark ready for review and back to draft", labels: "change labels and assignees" };
/** What a workflow lets agents do with this switch: No review brings some steps without the one beside it. */
const switchCan = (w: StepSettings, s: Exclude<SettableStep, "reply">): string => (stepAllowed(w, s === "ready" ? "draft" : s === "labels" ? "assignees" : s) ? SWITCH_CAN : STEP_CAN)[s];
/** What the workflow itself sets for each step (shared/pr-steps.ts): what No review brings with it is Review's, and `reply` is said under Review comments. `replies`: what was chosen there, which can change while what agents may do stays. */
const STEPS = SETTABLE_STEPS.filter(s => s !== "reply"), stepOf = (field: string) => STEPS.find(s => field === `step ${s}`);
const settingsOf = (w: Workflow): Record<string, unknown> => ({ ...Object.fromEntries(FIELDS.map(([f]) => [f, f === "reviewComments" ? commentsOf(w) : w[f]])), ...Object.fromEntries(STEPS.map(s => [`step ${s}`, w.steps?.[s]])), replies: w.steps?.reply });
const alone = (w: Workflow) => { const can = STEPS.filter(s => stepAllowed(w, s)); return can.length ? `agents may ${andList(can.map(s => switchCan(w, s)))} by themselves` : "agents ask before any other step"; };
/** No review is about whom an agent asks, never about what the forge asks for: a rule of the repository or its merge queue can still wait for a person. */
const MERGES = "Now they ask first. What the repository asks for before a merge still holds, like an approval.";
/** Everything a workflow holds, for a change that names it. */
const holds = (w: Workflow) => `${w.review === "none" ? "agents merge their own pull requests without asking you" : words.review(w.review)}; ${words.reviewComments(commentsOf(w))}; merge method ${words.mergeMethod(w.mergeMethod)}; shipping tool ${words.ship(w.ship)}; review fixes with ${words.reviewFix(w.reviewFix)}; ${alone(w)}`;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const plain = (v: unknown): string => v === undefined || v === null ? "not set" : typeof v === "string" ? v : JSON.stringify(v);
/** Each value of a merge queue or a deploy check that changes, one that goes away too. */
const parts = (was: unknown, now: unknown, path: string): string[] => isRecord(was) || isRecord(now)
  ? [...new Set([...Object.keys(isRecord(was) ? was : {}), ...Object.keys(isRecord(now) ? now : {})])].flatMap(k => parts(isRecord(was) ? was[k] : undefined, isRecord(now) ? now[k] : undefined, `${path} ${k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`))
  : JSON.stringify(was) === JSON.stringify(now) ? [] : [`${path}: ${plain(now)} (now ${plain(was)})`];

export type WorkflowWords = { label: string; detail: string; exact: unknown; /** What of the label isn't about letting agents do more. */ besides: string; /** Something besides that changes too, not only the way it is set. */ other: boolean };
/** What is still to do of a change, with the saved parts it doesn't name: what the card says, and what its press saves. */
function leftOf(change: SetPrWorkflowInput, config: PrWorkflowConfig): SetPrWorkflowInput {
  const given = { ...workflowInput(config, change) };
  // Taken away, or made with these very settings: it is so already.
  if (given.delete && !findWorkflow(config, given.delete.workflow)) delete given.delete;
  if (given.define) {
    // The name `defineWorkflow` gives one without.
    const from = given.define.from ? findWorkflow(config, given.define.from) : workflowById(config, config.rule.other), there = from && findWorkflow(config, given.define.name ?? `${from.name} copy`);
    const { name: _n, from: _f, ...patch } = given.define;
    if (there && from && sameSettings(there, copyWith(from, patch))) delete given.define;
  }
  return given;
}
/** The words, null when it is all that way already, or why it can't be done. */
export function workflowWords(change: SetPrWorkflowInput, { config, logins }: Workflows): WorkflowWords | null | string {
  const next = structuredClone(config);
  let given: SetPrWorkflowInput;
  try { given = leftOf(change, config); applyChange(next, given, logins); } catch (error) { return error instanceof Error ? error.message : String(error); }

  const at = (c: PrWorkflowConfig, repo: string) => { const e = c.repos[repoKey(repo)]; return { ...settingsOf(workflowFor(c, repo, logins).workflow), ...(e?.deploy ? { deploy: e.deploy } : {}), ...(e?.mergeQueue ? { mergeQueue: e.mergeQueue } : {}) }; };
  const named = change.repo, picked = [...new Set([...Object.entries(config.repos), ...Object.entries(next.repos)].filter(([, e]) => e.workflow).map(([r]) => r))].filter(r => !named || r !== repoKey(named)).sort();
  const rule = (k: "own" | "other"): Place => ({ name: k === "own" ? "your own repositories" : "every other repository", was: settingsOf(workflowById(config, config.rule[k])), now: settingsOf(workflowById(next, next.rule[k])) });
  const places: Place[] = [...(named ? [named] : []), ...picked].map((r): Place => ({ name: r, was: at(config, r), now: at(next, r) })).concat(rule("own"), rule("other")).filter(p => JSON.stringify(p.was) !== JSON.stringify(p.now));

  // The same change in several places is said once.
  const groups = new Map<string, { field: string; was: any; now: any; where: string[] }>();
  for (const p of places) for (const field of new Set([...Object.keys(p.was), ...Object.keys(p.now)])) {
    const id = JSON.stringify([field, p.was[field] ?? null, p.now[field] ?? null]);
    if (JSON.stringify(p.was[field]) === JSON.stringify(p.now[field])) continue;
    // Said already, by what it does.
    if (field === "replies" && p.was.reviewComments !== p.now.reviewComments) continue;
    groups.set(id, { field, was: p.was[field], now: p.now[field], where: [...groups.get(id)?.where ?? [], p.name] });
  }
  const steps = new Map<string, SettableStep[]>();
  const lets: { label: string; was: string }[] = [], rest: { text: string; where: string; /** No setting of its own any more: Review decides it. */ freed?: true }[] = [];
  for (const g of groups.values()) {
    const where = andList(g.where);
    if (g.field === "review" && g.now === "none") lets.unshift({ label: `let agents merge their own pull requests in ${where} without asking you`, was: MERGES });
    else if (g.field === "reviewComments" && g.now === "reply") lets.push({ label: `let agents reply and close review threads on GitHub in ${where} by themselves`, was: g.was === "off" ? "Now they are sent no review comments." : g.was === "prepare" ? "Now they prepare the replies and you send them." : "Now they only push the fix, and people write the comments." });
    else if (g.field === "deploy" || g.field === "mergeQueue") for (const text of parts(g.was, g.now, g.field === "deploy" ? "Deploy check" : "Merge queue")) rest.push({ text, where });
    else if (g.field === "replies") { const is = (v?: string) => v === "agent" ? "by themselves" : v ? "after asking" : "not chosen yet"; rest.push({ text: `Replies to review comments: ${is(g.now)} (now ${is(g.was)})`, where }); }
    else if (stepOf(g.field)) { const id = JSON.stringify([g.was ?? null, g.now ?? null, where]); steps.set(id, [...steps.get(id) ?? [], stepOf(g.field)!]); }
    else { const f = g.field as keyof typeof words; rest.push({ text: `${FIELDS.find(([k]) => k === f)![1]}: ${words[f](g.now)} (now ${words[f](g.was)})`, where }); }
  }

  for (const [id, of] of steps) {
    const [was, now, where] = JSON.parse(id) as [string | null, string | null, string], can = andList(of.map(s => SWITCH_CAN[s])), is = (v: string | null) => v === "agent" ? "by themselves" : v === null ? "as Review says" : "after asking";
    if (now === "agent") lets.push({ label: `let agents ${can} in ${where} by themselves`, was: was === null ? "Now that isn't set, so they ask first unless Review says No review." : "Now they ask first." });
    else rest.push({ text: `Agents ${can} ${is(now)} (now ${is(was)})`, where, ...(now === null ? { freed: true as const } : {}) });
  }

  // The workflows it names: what each holds, and what goes away.
  const flows: Workflow[] = [], held: string[] = [], does: string[] = [], now: string[] = [];
  // What it is now goes into the comparison too: a card that says "now squash" is wrong once somebody chose otherwise.
  const was: unknown[] = [];
  const show = (w: Workflow, old?: Workflow) => { if (flows.includes(w)) return; flows.push(w); if (old) { const { id: _id, ...held } = old; was.push(held); } const before = old && old.name !== w.name ? old.name : undefined; held.push(`"${w.name}"${before ? ` (now "${before}")` : ""} holds: ${holds(w)}.`); };
  const uses = (c: PrWorkflowConfig, repo: string) => workflowFor(c, repo, logins).workflow;
  if (named && change.workflow !== undefined && uses(config, named).id !== uses(next, named).id) { does.push(`use the workflow "${uses(next, named).name}" in ${named}`); show(uses(next, named), uses(config, named)); }
  // The same workflow either way, but picked for it or by the rule: a later change of the rule tells them apart.
  const picks = (c: PrWorkflowConfig) => named ? c.repos[repoKey(named)]?.workflow ?? null : null, pick = change.workflow !== undefined && !does.length && picks(config) !== picks(next);
  if (named && pick) {
    const w = uses(next, named), kept = picks(next) !== null;
    does.push(kept ? `keep ${named} on the workflow "${w.name}", whatever the rule says` : `let ${named} follow the rule for its workflow`);
    now.push(kept ? `Now it follows the rule, which picks "${w.name}" too.` : `Now "${w.name}" is picked for it, and the rule picks "${w.name}" too.`); show(w);
  }
  for (const k of ["own", "other"] as const) if (change.rule?.[k] && config.rule[k] !== next.rule[k]) { does.push(`use the workflow "${workflowById(next, next.rule[k]).name}" in ${rule(k).name}`); show(workflowById(next, next.rule[k]), workflowById(config, config.rule[k])); }
  if (given.define) { const made = next.workflows.find(w => !config.workflows.some(x => x.id === w.id)); if (made) { does.push(`make the workflow "${made.name}"`); show(made); } }
  if (given.edit) { const was = findWorkflow(config, given.edit.workflow), now = was && next.workflows.find(w => w.id === was.id); if (was && now && JSON.stringify(was) !== JSON.stringify(now)) { does.push(`change the workflow "${was.name}"`); show(now, was); } }
  const gone = given.delete ? findWorkflow(config, given.delete.workflow)?.name : undefined;
  if (gone) does.push(`delete the workflow "${gone}"`);
  if (!lets.length && !rest.length && !does.length) return null;

  const one = rest.length && rest.every(r => r.where === rest[0]!.where) ? ` for ${rest[0]!.where}` : "";
  const alone = !lets.length && !does.length && rest.length === 1 && rest[0]!.text.length <= 90;
  // Under a workflow's own words its single settings are said below, not counted.
  const besides = [...does, ...(rest.length && !does.length ? [alone ? `change a setting${one}: ${rest[0]!.text}` : `change ${rest.length} ${lets.length ? "more " : ""}setting${rest.length === 1 ? "" : "s"}${one}`] : [])];
  const label = [...lets.map(l => l.label), ...besides], sentence = (of: string[]) => of.length ? `${of[0]![0]!.toUpperCase()}${of.join(", and ").slice(1)}` : "";
  // Where stands on each line, unless the label says that very place.
  const lines = alone ? [] : [...now, ...new Set(lets.map(l => l.was)), ...rest.map(r => `${r.text}${one && !does.length ? "" : ` for ${r.where}`}.`), ...held];
  return { label: sentence(label), detail: lines.join(" "), besides: sentence(besides), other: rest.some(r => !r.freed),
    exact: { places: places.map(p => [p.name, p.was, p.now]), flows: flows.map(({ id: _id, ...w }) => w), was, gone: gone ?? null, ...(pick ? { pick: [picks(config), picks(next)] } : {}) } };
}

/** What a card said a change does, to go with its call: `saveWorkflow` compares it with what the save would do. */
export function workflowShown(change: SetPrWorkflowInput, at: Workflows): string | null {
  const said = workflowWords(change, at);
  return said && typeof said !== "string" ? createHash("sha256").update(JSON.stringify(said.exact)).digest("hex") : null;
}
/** The save of Settings, of an agent's confirm and of a card's press. A press says what its card showed, and changes nothing when the save would do something else. */
export function saveWorkflow(config: PrWorkflowConfig, { shown, answered, ...change }: SetPrWorkflowInput & { shown?: string; answered?: true }, logins: readonly string[], /** It came through a tool, and names only what changes. */ parts = false): void {
  if (shown !== undefined && workflowShown(change, { config, logins }) !== shown) throw new Error("How pull requests ship changed since the card showed it, so nothing was changed.");
  applyChange(config, shown !== undefined ? leftOf(change, config) : parts ? workflowInput(config, change) : change, logins, answered);
}
