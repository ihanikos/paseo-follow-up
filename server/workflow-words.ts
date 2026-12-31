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

export type WorkflowWords = { label: string; detail: string; exact: unknown; /** What of the label isn't about letting agents do more. */ besides: string; /** Something besides that changes too, not only the way it is set. */ other: boolean; /** Each setting that changes without letting agents do more: its name, and from what to what. */ rest: { name: string; text: string }[] };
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
/** All that is set for one repository. */
const ofRepo = (c: PrWorkflowConfig, repo: string, logins: readonly string[]): Record<string, unknown> => { const e = c.repos[repoKey(repo)]; return { ...settingsOf(workflowFor(c, repo, logins).workflow), ...(e?.deploy ? { deploy: e.deploy } : {}), ...(e?.mergeQueue ? { mergeQueue: e.mergeQueue } : {}) }; };
/** The workflows once a change is saved. */
export function afterChange(change: SetPrWorkflowInput, { config, logins }: Workflows): PrWorkflowConfig {
  const next = structuredClone(config);
  applyChange(next, leftOf(change, config), logins);
  return next;
}
/** Several places by a few names and how many more: the whole list is in `exact`. */
const PLACES_MAX = 4, someOf = (where: readonly string[]) => where.length <= PLACES_MAX ? andList(where) : `${where.slice(-2).join(", ")} and ${where.length - 2} more repositories`;
/** The words, null when it is all that way already, or why it can't be done. */
export function workflowWords(change: SetPrWorkflowInput, { config, logins }: Workflows): WorkflowWords | null | string {
  const next = structuredClone(config);
  let given: SetPrWorkflowInput;
  try { given = leftOf(change, config); applyChange(next, given, logins); } catch (error) { return error instanceof Error ? error.message : String(error); }

  const at = (c: PrWorkflowConfig, repo: string) => ofRepo(c, repo, logins);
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
  const lets: { label: string; was: string }[] = [], rest: { name: string; text: string; where: string; /** No setting of its own any more: Review decides it. */ freed?: true }[] = [];
  for (const g of groups.values()) {
    const where = someOf(g.where);
    if (g.field === "review" && g.now === "none") lets.unshift({ label: `let agents merge their own pull requests in ${where} without asking you`, was: MERGES });
    else if (g.field === "reviewComments" && g.now === "reply") lets.push({ label: `let agents reply and close review threads on GitHub in ${where} by themselves`, was: g.was === "off" ? "Now they are sent no review comments." : g.was === "prepare" ? "Now they prepare the replies and you send them." : "Now they only push the fix, and people write the comments." });
    else if (g.field === "deploy" || g.field === "mergeQueue") for (const text of parts(g.was, g.now, g.field === "deploy" ? "Deploy check" : "Merge queue")) rest.push({ name: fieldName(g.field), text, where });
    else if (g.field === "replies") { const is = (v?: string) => v === "agent" ? "by themselves" : v ? "after asking" : "not chosen yet"; rest.push({ name: fieldName(g.field), text: `Replies to review comments: ${is(g.now)} (now ${is(g.was)})`, where }); }
    else if (stepOf(g.field)) { const id = JSON.stringify([g.was ?? null, g.now ?? null, where]); steps.set(id, [...steps.get(id) ?? [], stepOf(g.field)!]); }
    else { const f = g.field as keyof typeof words; rest.push({ name: fieldName(g.field), text: `${FIELDS.find(([k]) => k === f)![1]}: ${words[f](g.now)} (now ${words[f](g.was)})`, where }); }
  }

  for (const [id, of] of steps) {
    const [was, now, where] = JSON.parse(id) as [string | null, string | null, string], can = andList(of.map(s => SWITCH_CAN[s])), is = (v: string | null) => v === "agent" ? "by themselves" : v === null ? "as Review says" : "after asking";
    if (now === "agent") lets.push({ label: `let agents ${can} in ${where} by themselves`, was: was === null ? "Now that isn't set, so they ask first unless Review says No review." : "Now they ask first." });
    else rest.push({ name: `Agents ${can}`, text: `Agents ${can} ${is(now)} (now ${is(was)})`, where, ...(now === null ? { freed: true as const } : {}) });
  }

  // The workflows it names: what each holds, and what goes away.
  const flows: Workflow[] = [], held: string[] = [], does: string[] = [], now: string[] = [], /** Which workflow where, of `does`. */ sets: string[] = [];
  // What it is now goes into the comparison too: a card that says "now squash" is wrong once somebody chose otherwise.
  const was: unknown[] = [];
  const show = (w: Workflow, old?: Workflow) => { if (flows.includes(w)) return; flows.push(w); if (old) { const { id: _id, ...held } = old; was.push(held); } const before = old && old.name !== w.name ? old.name : undefined; held.push(`"${w.name}"${before ? ` (now "${before}")` : ""} holds: ${holds(w)}.`); };
  const uses = (c: PrWorkflowConfig, repo: string) => workflowFor(c, repo, logins).workflow;
  if (named && change.workflow !== undefined && uses(config, named).id !== uses(next, named).id) { does.push(`use the workflow "${uses(next, named).name}" in ${named}`); sets.push(`"${uses(next, named).name}" for ${named}`); show(uses(next, named), uses(config, named)); }
  // The same workflow either way, but picked for it or by the rule: a later change of the rule tells them apart.
  const picks = (c: PrWorkflowConfig) => named ? c.repos[repoKey(named)]?.workflow ?? null : null, pick = change.workflow !== undefined && !does.length && picks(config) !== picks(next);
  if (named && pick) {
    const w = uses(next, named), kept = picks(next) !== null;
    does.push(kept ? `keep ${named} on the workflow "${w.name}", whatever the rule says` : `let ${named} follow the rule for its workflow`);
    now.push(kept ? `Now it follows the rule, which picks "${w.name}" too.` : `Now "${w.name}" is picked for it, and the rule picks "${w.name}" too.`); show(w);
  }
  for (const k of ["own", "other"] as const) if (change.rule?.[k] && config.rule[k] !== next.rule[k]) { does.push(`use the workflow "${workflowById(next, next.rule[k]).name}" in ${rule(k).name}`); sets.push(`"${workflowById(next, next.rule[k]).name}" for ${rule(k).name}`); show(workflowById(next, next.rule[k]), workflowById(config, config.rule[k])); }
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
  return { label: sentence(label), detail: lines.join(" "), besides: sets.length && sets.length === besides.length ? `This sets the workflow ${andList(sets)}` : sentence(besides), other: rest.some(r => !r.freed), rest: rest.map(r => ({ name: r.name, text: `${r.text} for ${r.where}.` })),
    exact: { places: places.map(p => [p.name, p.was, p.now]), flows: flows.map(({ id: _id, ...w }) => w), was, gone: gone ?? null, ...(pick ? { pick: [picks(config), picks(next)] } : {}), lets: places.map(p => [p.name, gained(p.was, p.now)]) } };
}

/** All of what a change does as it is now, as its card keeps it (`exact`), to go with its call: `saveWorkflow` holds the save to it. */
export function workflowShown(change: SetPrWorkflowInput, at: Workflows): string | null {
  const said = workflowWords(change, at);
  return said && typeof said !== "string" ? JSON.stringify(said.exact) : null;
}

/** A press that does nothing, and why: what its card is about changed since. */
export class ChangedSinceCard extends Error {}
export const SETTING_CHANGED = "How pull requests ship changed since the card showed it, so nothing was changed.";
type Row = Record<string, unknown>;
/** Review comments as they are saved: `prepare` is a word for "reply" without the step `reply`. */
const saved = (p: Row, field: string) => field === "reviewComments" && p[field] === "prepare" ? "reply" : p[field] ?? null;
const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** The steps agents could take by themselves on the settings `now` and couldn't on `was`. */
const gained = (was: Row, now: Row) => {
  const as = (p: Row) => ({ review: p.review, reviewComments: saved(p, "reviewComments"), steps: Object.fromEntries([...STEPS.map(s => [s, p[`step ${s}`]]), ["reply", p.replies]].filter(([, v]) => v)) }) as StepSettings;
  return (Object.keys(STEP_CAN) as (keyof typeof STEP_CAN)[]).filter(s => stepAllowed(as(now), s) && !stepAllowed(as(was), s));
};
const fieldName = (field: string) => FIELDS.find(([f]) => f === field)?.[1] ?? (field === "deploy" ? "Deploy check" : field === "mergeQueue" ? "Merge queue" : field === "replies" ? "Replies to review comments" : `Agents ${SWITCH_CAN[stepOf(field)!]}`);
const valueName = (p: Row, field: string): string => field === "replies" || stepOf(field) ? p[field] === "agent" ? "by themselves" : p[field] === "ask" ? "after asking" : "not set" : words[field as keyof typeof words](p[field] as never);
/** A merge queue and a deploy check are several values, so they are named and not read out. */
const whole = (field: string) => field === "deploy" || field === "mergeQueue";
const known = (field: string) => field === "deploy" || field === "mergeQueue" || field === "replies" || !!stepOf(field) || FIELDS.some(([f]) => f === field);
/** Whether two of `exact` say the same. A card from before the steps were kept (`lets`) is compared without them. */
export function stillExact(card: string, now: string): boolean {
  if (card === now) return true;
  try { const { lets, ...rest } = JSON.parse(now) as Row; return !!lets && !("lets" in (JSON.parse(card) as Row)) && JSON.stringify(rest) === card; } catch { return false; }
}
/** What a change of one repository's own fields names, and nothing that comes with a whole workflow. */
const OF_ONE_REPO: ReadonlySet<string> = new Set(["repo", "setting", "mergeMethod", "reviewFix", "reviewComments", "review", "steps", "deploy", "mergeQueue"]);
/**
 * What a card about one repository's fields changes, each to what. Without what it was, so a no still counts once
 * something else moved. Null: it names more than such fields, or what the card kept can't be read.
 */
export function changesTo(change: SetPrWorkflowInput, card: string): [place: string, field: string, to: unknown][] | null {
  if (!change.repo || Object.entries(change).some(([k, v]) => v !== undefined && !OF_ONE_REPO.has(k))) return null;
  try {
    const rows = (JSON.parse(card) as { places: [string, Row, Row][] }).places.flatMap(([name, was, to]) => [...new Set([...Object.keys(was), ...Object.keys(to)])].filter(f => !equal(was[f], to[f])).sort().map((f): [string, string, unknown] => [repoKey(name), f, to[f] ?? null]));
    return rows.length ? rows : null;
  } catch { return null; }
}
/**
 * Whether the press of a card about one repository's fields still does what the card said, on the settings as they are
 * now (a-press-changes-its-own-part): each field it names is as it was then, or already as it says. A third value holds
 * all of it back. What else changed meanwhile is neither compared nor written, but it can give the same change more
 * meaning: what agents may do after it, and couldn't right before, is never more than the card said. Null: no such card,
 * or what it kept can't be read, so all of it has to be as it was.
 */
export function ownPart(change: SetPrWorkflowInput, card: string, at: Workflows): { done: boolean } | { why: string } | null {
  const { repo } = change;
  if (!repo || Object.entries(change).some(([k, v]) => v !== undefined && !OF_ONE_REPO.has(k))) return null;
  let kept: unknown, lets: unknown;
  try { ({ places: kept, lets } = JSON.parse(card) as { places?: unknown; lets?: unknown }); } catch { return null; }
  const place = Array.isArray(kept) && kept.length === 1 && Array.isArray(kept[0]) ? kept[0] as unknown[] : [];
  const [name, was, to] = place;
  if (typeof name !== "string" || repoKey(name) !== repoKey(repo) || !isRecord(was) || !isRecord(to)) return null;
  const fields = [...new Set([...Object.keys(was), ...Object.keys(to)])], named = fields.filter(f => !equal(saved(was, f), saved(to, f)));
  if (!named.length || fields.some(f => !known(f))) return null;
  // The steps the card said, as it kept them; one from before they were kept says them by its settings.
  const mine = Array.isArray(lets) && Array.isArray(lets[0]) && Array.isArray(lets[0][1]) ? lets[0][1] as unknown[] : gained(was, to);

  const now = ofRepo(at.config, repo, at.logins), next = structuredClone(at.config);
  const other = named.find(f => !equal(saved(now, f), saved(was, f)) && !equal(saved(now, f), saved(to, f)));
  if (other) return { why: whole(other) ? `${fieldName(other)} for ${repo} changed since this card. Nothing was changed.` : `${fieldName(other)} for ${repo} changed since this card: it is "${valueName(now, other)}" now, and the card was about "${valueName(was, other)}" becoming "${valueName(to, other)}". Nothing was changed.` };
  try { applyChange(next, leftOf(change, at.config), at.logins); } catch (error) { return { why: error instanceof Error ? error.message : String(error) }; }
  const after = ofRepo(next, repo, at.logins), more = gained(now, after).filter(s => !mine.includes(s));
  if (more.length) return { why: `Other settings for ${repo} changed since this card, so the same change would now also let agents ${andList(more.map(s => STEP_CAN[s]))} by themselves. Nothing was changed.` };
  // What it would write now is what the card said, and in no other place: "as the rule says" can mean something else by now.
  const differs = [...new Set([...Object.keys(now), ...Object.keys(after)])].find(f => !equal(saved(now, f), saved(after, f)) && !named.includes(f)) ?? named.find(f => !equal(saved(after, f), saved(to, f)));
  if (differs) return { why: `Other settings for ${repo} changed since this card, so the same change would now ${whole(differs) ? `change the ${fieldName(differs).toLowerCase()}` : `set ${fieldName(differs)} to "${valueName(after, differs)}"`}. Nothing was changed.` };
  const wide = workflowWords(change, at);
  if (typeof wide === "string") return { why: wide };
  if (wide && (wide.exact as { places: [string][] }).places.some(([p]) => repoKey(p) !== repoKey(repo))) return { why: SETTING_CHANGED };
  if (named.every(f => equal(saved(now, f), saved(to, f)))) return { done: true };
  // Which label merges is told by the saved merge queue, so who may change labels and that queue mean something together.
  const moved = (f: string) => !named.includes(f) && !equal(saved(now, f), saved(was, f));
  const together = [...(named.includes("mergeQueue") ? ["review", "step labels"].filter(moved) : []), ...(mine.includes("labels") && !mine.includes("merge") && moved("mergeQueue") ? ["mergeQueue"] : [])];
  if (together.length) return { why: `${andList(together.map(fieldName))} for ${repo} changed since this card, and together with this change that can decide which label merges a pull request. Nothing was changed.` };
  return { done: false };
}
/** The save of Settings, of an agent's confirm and of a card's press. A press brings what its card showed, and changes nothing when the save would do anything else. */
export function saveWorkflow(config: PrWorkflowConfig, { shown, answered, ...change }: SetPrWorkflowInput & { shown?: string; answered?: true }, logins: readonly string[], /** It came through a tool, and names only what changes. */ parts = false): void {
  if (shown !== undefined) {
    const own = ownPart(change, shown, { config, logins });
    if (own ? "why" in own : !stillExact(shown, workflowShown(change, { config, logins }) ?? "")) throw new ChangedSinceCard(own && "why" in own ? own.why : SETTING_CHANGED);
    if (own && "done" in own && own.done) return;
  }
  applyChange(config, shown !== undefined ? leftOf(change, config) : parts ? workflowInput(config, change) : change, logins, answered);
}
