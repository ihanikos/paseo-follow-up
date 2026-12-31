import { randomUUID } from "node:crypto";
import { z } from "zod";
import { clipText } from "../shared/clip-text";
import { andList, type DispatchRecord } from "../shared/dispatch";
import { parsePrKey, prKeyUrl } from "../shared/forge";
import type { Pr, Workspace } from "../shared/model";
import type { BatchKind } from "../shared/pr-inbox";
import { alwaysStep, BATCH_STEP, stepAllowed, STEP_CAN as CAN, type PrStep, type SettableStep, type StepSettings } from "../shared/pr-steps";
import { isDismissed, isOpen, nextQuestionId, QUESTION_ASK_TITLE_MAX, questionTitle, type Question, type QuestionMode } from "../shared/questions";
import { workflowById, workflowFor, type PrWorkflowConfig } from "../shared/workflows";
import { repoKey } from "../shared/reviewers";
import type { AgentTool } from "./agent-actions";
import { actsOf, CARD_IS_THE_ASK, isStepCard, sameStep, SHELL_STEP, STAYS, type FrozenAct, type Said } from "./card-acts";
import { markTogether } from "./step-cards-together";
import { BATCH_VERB, HELD, type ActContext } from "./held-acts";
import { HeldBack, type PrAnswers, type SeenThread } from "./pr-answers";
import { foldName, namesOn, type Act, type Cover, type Known, type Target, type Verb } from "./their-word";
import type { Above } from "./their-word-gate";
import { SWITCH_CAN, type WorkflowWords } from "./workflow-words";

/**
 * a-pr-step-needs-permission (docs/prs.md#agents-ask-first): the one gate every agent's step on a pull request passes
 * right before it runs. The repository's PR workflow allows it (shared/pr-steps.ts), or the developer said so to this
 * agent, or they press the card this makes. What can't be read counts as no.
 */

/** The step each act is. Null: it is on no pull request, so only the Assistant's own rule holds it (server/held-acts.ts). */
export const VERB_STEP: Readonly<Record<Verb, PrStep | null>> = {
  merge: "merge", "merge-when-ready": "merge", "fast-track": "merge", approve: "review", unapprove: "review", review: "review", "request-changes": "review",
  reply: "reply", resolve: "reply", ready: "ready", draft: "draft", "ask-review": "reviewers", "unask-review": "reviewers",
  label: "labels", unlabel: "labels", assign: "assignees", unassign: "assignees", retarget: "retarget",
  reopen: "close", comment: "comment", update: "update", open: null, close: null, archive: null, report: null,
};
/** "Close" is an issue's in the tools, and a pull request's in the shell (server/pr-shell-guard.ts). */
export const stepOf = (act: Pick<Act, "verb" | "targets">): PrStep | null => act.verb === "close" && act.targets.length > 0 && act.targets.every(t => t.kind === "pr") ? "close" : VERB_STEP[act.verb];
export { SHELL_STEP };
/** The RPCs that change a pull request on its forge. An agent's call reaches one only through this gate (server/rpc-bridge.ts). */
export const PR_WRITES: ReadonlySet<string> = new Set(["follow.pr-batch", "follow.pr-thread", "follow.pr-review-act", "follow.confirm-pr-action", "follow.request-reviewers", "follow.rerun-checks"]);
/** Every tool that writes on a pull request, and what its steps are: "batch" by its action, "review" by its op. */
export const TOOL_STEP: Partial<Record<AgentTool, PrStep | "batch" | { free: string }>> = {
  add_reviewers: "reviewers", merge: "merge", enable_merge_when_ready: "merge", pr_reply: "reply", pr_resolve: "reply", pr_review: "review", pr_batch: "batch",
  disable_merge_when_ready: { free: "Stopping a merge never waits. It says why." },
  rerun_checks: { free: "The same checks run again on the same commit." },
  pr_send_to_agent: { free: "It starts an agent and writes nothing there. That agent's own steps are asked for." },
  pr_viewed: { free: "Only the developer sees their own Viewed marks." },
};
/** Stopping a merge is free, but it can undo what a person pressed, so it always says why and the developer sees that. */
export const stopReason = z.string().trim().min(1).max(300).optional();
export const WHY_STOPPED = "give reason, one line for the developer: why this merge has to stop.";
/** Settings that say what agents may do alone, so a change that allows more takes the developer's press. */
export const LOOSENS: readonly AgentTool[] = ["set_pr_workflow", "use_host_settings"];

const BATCH_ACT: Partial<Record<BatchKind, Verb>> = {
  ready: "ready", draft: "draft", add_reviewers: "ask-review", remove_reviewers: "unask-review", add_labels: "label", remove_labels: "unlabel",
  add_assignees: "assign", remove_assignees: "unassign", retarget: "retarget", unretarget: "retarget",
};
export const prTarget = (key: string): Target => ({ kind: "pr", key, name: key, ...(prKeyUrl(key) ? { url: prKeyUrl(key)! } : {}) });
export type StepContext = ActContext & {
  /** Whom the developer saved for the repository: never who was only asked last. */ saved(repo: string): readonly { login: string; name: string | null }[];
  /** The branch a retarget would move it to; null when that isn't known. */ into(key: string): Promise<string | null>;
  /** The branch its undo would move it back to; null when there is nothing to undo. */ back?(key: string): Promise<string | null>;
};
type Built = { act: Act | null; input?: unknown } | { stop: string };

/** The table says it is a step, and nothing here says which act: it never runs unasked. */
const unknown = (what: string): Built => ({ stop: `Follow-up doesn't know yet how to ask for ${what}, so nothing ran.` });
/** What a call does on pull requests, read right before it runs. `act` null: nothing that needs a permission, or nothing left to do. */
export async function stepAct(tool: AgentTool, args: any, at: StepContext): Promise<Built> {
  const held = HELD[tool] ? await HELD[tool]!(args, at) : null;
  if (held && ("stop" in held || held.act)) return held;
  if (tool === "add_reviewers") {
    const rows = args.rows as { pr: string; reviewers: string[]; source?: string }[];
    return { act: { ...named("ask-review", rows.map(r => ({ key: r.pr, logins: r.reviewers })), at), ...(rows.some(r => r.source === "defaults") ? { filled: true as const } : {}) } };
  }
  if (tool === "pr_resolve") return { act: { verb: "resolve", targets: [prTarget(args.key)] } };
  if (tool !== "pr_batch") return held ?? unknown(tool);
  const action = args.action as BatchKind, verb = BATCH_ACT[action];
  // Free by the table, or a merge or an approval whose plan has nothing left.
  if (!verb) return held && (BATCH_VERB[action] || typeof BATCH_STEP[action] === "object") ? held : unknown(`pr_batch ${action}`);
  const plan = await at.call("follow.pr-batch-plan", args) as { runs: { key: string; reviewers?: string[]; }[] }, keys = [...new Set(plan.runs.map(r => r.key))];
  if (!keys.length) return { act: null };
  const input = { ...args, only: keys };
  if (verb === "ask-review" || verb === "unask-review") return { act: { ...named(verb, keys.map(key => ({ key, logins: (args.reviewers as string[] | undefined) ?? plan.runs.filter(r => r.key === key).flatMap(r => r.reviewers ?? []) })), at), ...(args.reviewers ? {} : { filled: true as const }) }, input };
  if (verb === "retarget") {
    // It only ever goes to one branch, so "retarget it" says enough, and another branch's name says something else.
    const to = await Promise.all(keys.map(async k => await (args.action === "retarget" ? at.into(k) : at.back?.(k))?.catch(() => null) ?? null));
    const branches = [...new Set(to)];
    return { act: { verb, targets: keys.map(prTarget), ...(to.includes(null) ? {} : { names: branches.map(is => ({ is: is! })), saved: true as const, ...(branches.length > 1 ? { each: Object.fromEntries(keys.map((k, i) => [k, [to[i]!]])) } : {}) }) }, input };
  }
  if ((verb === "assign" || verb === "unassign") && args.reviewers?.length) {
    // The people saved for a repository are its reviewers: they tell who a name means, never whom to assign when none is named.
    const { saved: _saved, ...act } = named(verb, keys.map(key => ({ key, logins: args.reviewers as string[] })), at);
    return { act, input };
  }
  return { act: { verb, targets: keys.map(prTarget), ...(args.reviewers?.length ? { names: (args.reviewers as string[]).map(is => ({ is })) } : {}) }, input };
}
/** Whom a step asks on each pull request: its own people there, never everybody's of the whole call. */
export function named(verb: Verb, rows: readonly { key: string; logins: readonly string[] }[], at: Pick<StepContext, "saved">): Act {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), listOf = (key: string) => { const p = parsePrKey(key); return p ? at.saved(p.repo) : []; };
  const logins = rows.flatMap(r => r.logins).filter((l, i, all) => all.findIndex(x => same(x, l)) === i), of = (r: { logins: readonly string[] }) => JSON.stringify(r.logins.map(l => l.toLowerCase()).sort());
  const lists = rows.flatMap(r => listOf(r.key)), names = logins.map(is => { const name = lists.find(p => same(p.login, is))?.name; return { is, ...(name ? { also: [name, name.split(" ")[0]!] } : {}) }; });
  // Everybody each word could mean: a login, a whole name, or the start of one.
  const people = new Map<string, Set<string>>();
  for (const p of [...lists, ...logins.map(login => ({ login, name: null }))]) { const id = p.login.toLowerCase(), all = people.get(id) ?? new Set<string>(); all.add(foldName(p.login)); if (p.name) all.add(foldName(p.name)); people.set(id, all); }
  const vague = [...new Set(names.flatMap(n => [n.is, ...n.also ?? []]).map(foldName))].filter(x => [...people.values()].filter(all => [...all].some(a => a === x || a.startsWith(`${x} `))).length > 1);
  return { verb, targets: rows.map(r => prTarget(r.key)), names, ...(vague.length ? { vague } : {}),
    ...(new Set(rows.map(of)).size > 1 ? { each: Object.fromEntries(rows.map(r => [r.key, r.logins])) } : {}),
    ...(logins.length && rows.every(r => r.logins.every(l => listOf(r.key).some(p => same(p.login, l)))) ? { saved: true as const } : {}) };
}

const who = (act: Act) => andList((act.names ?? []).map(n => n.also?.[0] ? `${n.also[0]} (${n.is})` : n.is));
/** More names than this would push the pull request out of the card's title: it says how many, and its text says who. */
const NAMES_LINE = 60;
const counted = (act: Act) => !!act.each || (act.names?.length ?? 0) > 1 && who(act).length > NAMES_LINE;
/** The same step on one of its pull requests, with only what it names there. */
function onOne(act: Act, t: Target): Act {
  const { each, ...rest } = act;
  return { ...rest, targets: [t], ...(each ? { names: namesOn(act, t.key) } : {}) };
}
/** The step in the worker's words, for its card. `whole`: every name, for what is compared and said once it is over. */
export function stepWords(act: Act, whole = false): string {
  const on = act.targets.length === 1 ? act.targets[0]!.name : `${act.targets.length} pull requests`, many = (act.names?.length ?? 0) > 1,
    short = !whole && counted(act), names = short ? `${act.names!.length}${act.verb === "label" || act.verb === "unlabel" ? "" : " people"}` : who(act);
  switch (act.verb) {
    case "ask-review": return `Ask ${names} to review ${on}`;
    case "unask-review": return `Take back the review request to ${names} on ${on}`;
    case "ready": return `Mark ${on} ready for review`;
    case "draft": return `Turn ${on} back into a draft`;
    case "label": return short ? `Add ${names} labels to ${on}` : `Add the label${many ? "s" : ""} ${names} to ${on}`;
    case "unlabel": return short ? `Remove ${names} labels from ${on}` : `Remove the label${many ? "s" : ""} ${names} from ${on}`;
    case "assign": return `Assign ${on} to ${names}`;
    case "unassign": return `Unassign ${names} from ${on}`;
    case "retarget": return `Change the base branch of ${on}${names && !short ? ` to ${names}` : ""}`;
    case "merge": return `Merge ${on}`;
    case "merge-when-ready": return `Merge ${on} by itself once it is ready`;
    case "fast-track": return `Fast-track ${on}`;
    case "close": return `Close ${on}`;
    case "reopen": return `Reopen ${on}`;
    case "comment": return `Comment on ${on}`;
    case "update": return `Update ${on}`;
    default: return `${act.verb} ${on}`;
  }
}
/** What a press runs, and what is compared right before it does: each pull request's own people, and the commit too where the press merges it. */
export function stepSaid(act: Act, heads: ReadonlyMap<string, string | null>): Said {
  const merges = VERB_STEP[act.verb] === "merge", groups = new Map<string, string[]>(), one = act.targets.length === 1;
  if (act.each) for (const t of act.targets) { const people = who(onOne(act, t)); groups.set(people, [...groups.get(people) ?? [], t.name]); }
  return { label: stepWords(act), detail: act.each ? [...groups].map(([people, on]) => `${people}: ${on.join(", ")}.`).join(" ") : [counted(act) ? `${who(act)}.` : "", one ? "" : `${act.targets.map(t => t.name).join(", ")}.`].filter(Boolean).join(" "),
    items: act.targets.map(t => { const one = onOne(act, t); return { key: t.key, name: stepWords(one, true).replace(/^./, c => c.toLowerCase()), exact: JSON.stringify([act.verb, (one.names ?? []).map(n => act.verb === "retarget" ? n.is : n.is.toLowerCase()).sort(), merges ? heads.get(t.key) ?? null : null]) }; }) };
}

/** The verbs the Assistant's own rule holds already, with its own card (server/their-word-gate.ts). */
export const HELD_VERBS: ReadonlySet<Verb> = new Set(["merge", "merge-when-ready", "fast-track", "approve", "unapprove", "review", "request-changes", "reply"]);
export const isStep = (tool: AgentTool): boolean => !!TOOL_STEP[tool] && typeof TOOL_STEP[tool] === "string";

type AgentRow = { id: string; archivedAt?: string | null; parentAgentId?: string | null; labels?: Readonly<Record<string, string>> | null };
/** Five up is more than anybody nests, and each is a chat to read. */
const ABOVE_MAX = 5;
/**
 * The agents above one, nearest first, up Paseo's parent link: to one nobody started, an archived one or the Assistant.
 * And to one that isn't loaded: Paseo may start its provider again to read its chat, and what stands above a chat nobody
 * read can't count either, for a later no may be in it.
 */
export async function agentsAbove<R extends AgentRow>(caller: string, row: (id: string) => R | undefined, d: { loaded(id: string): boolean; assistant(row: R): Promise<boolean> }): Promise<R[]> {
  const out: R[] = [], seen = new Set([caller]), above = (id: string) => { const a = row(id); return a?.parentAgentId ?? a?.labels?.["paseo.parent-agent-id"] ?? null; };
  for (let id = above(caller); id && !seen.has(id) && out.length < ABOVE_MAX; id = above(id)) {
    const a = row(id);
    if (!a || a.archivedAt || !d.loaded(id) || await d.assistant(a)) break;
    seen.add(id); out.push(a);
  }
  return out;
}

/** `always`: the press also lets agents take this step by themselves from then on, in this one repository. */
export type Always = { repo: string; step: SettableStep };
export type StepArgs = { by: string; tool: AgentTool | typeof SHELL_STEP; args: Record<string, unknown>; always?: Always };
/** What "Always" saves. For replies it is Review comments' "Fix and reply" too. */
export const alwaysChange = ({ repo, step }: Always) => ({ repo, steps: { [step]: "agent" as const }, ...(step === "reply" ? { reviewComments: "reply" as const } : {}), answered: true as const });
const alwaysDo = ({ repo, step }: Always) => `agents ${step === "reviewers" ? "ask people you saved for reviews" : SWITCH_CAN[step]} by themselves in ${repo}`;
export const alwaysWords = (a: Always): string => `From then on ${alwaysDo(a)}, on your own pull requests.`;
/** The same right after the press, when it is still being saved. */
export const alwaysSaid = (a: Always): string => `Saving it: ${alwaysDo(a)} from now on.`;
type Allowed = { id: string; threads: readonly { id: string; last: string }[] };
/** What the developer ticked in New (a start's `allows`), for a call on `key`: that agent, that pull request and the threads open then; else null. */
export const startAllows = (caller: string, key: string, a: DispatchRecord["allows"] | null): Allowed | null =>
  a?.step === "reply" && a.pr.toLowerCase() === key.toLowerCase() ? { id: `start:${caller}`, threads: a.threads } : null;
export type StepGateDeps = {
  /** The Assistant that runs now (an earlier one is refused by throwing). */ assistant(caller: string): Promise<boolean>;
  /** The workspace that holds this agent's cards; null when Follow-up doesn't follow it. */ holder(caller: string): Promise<Workspace | null>;
  /** The agents that started this one, nearest first, by Paseo's parent link (never what the agent says), each with the workspace that holds its cards. */ family?(caller: string): Promise<readonly { agent: string; holder: Workspace | null }[]>;
  /** The saved workflow of a repository. */ workflow(repo: string): Promise<StepSettings | null>;
  /** Answers on review comments that wait for the developer's press (server/pr-answers.ts). */
  answers: Pick<PrAnswers, "prepare" | "use" | "unused" | "direct" | "done" | "newest">;
  /** What the developer allowed this agent for single threads of a pull request when they started it: `id` is that permission's own. */
  allows?(caller: string, key: string): Promise<Allowed | null>;
  /** Whether the developer opened it, from any of their accounts; null: not known. */ mine(key: string): Promise<boolean | null>;
  /** Runs `work` on the developer's word, else answers with `refuse` (TheirWord.run). */
  word(caller: string, act: Act, work: (saw: (answer: unknown) => void) => Promise<unknown>, as: { own: readonly string[] | null; ended?: Known["ended"]; family?: readonly Above[]; refuse(covers: readonly Cover[]): Promise<unknown> }): Promise<unknown>;
  /** What the card's press will run, in the worker's words. Throws why it can't be done. */ freeze(workspaceId: string, args: StepArgs): Promise<FrozenAct>;
  store: { mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  mode(): Promise<QuestionMode>;
  /** The worker asked something itself. */ asked(caller: string, workspaceId: string, question: Question): void;
  now?(): number;
};

const openPr = (p: Pr) => !p.snapshot?.state || p.snapshot.state === "OPEN";
const ownOf = (w: Workspace | null) => (w?.prs ?? []).filter(openPr).map(p => p.key);
/** Those that were over or taken out, with when. */
function endedOf(w: Workspace | null): NonNullable<Known["ended"]> {
  const when = (...at: (string | null | undefined)[]) => { const t = at.map(x => Date.parse(x ?? "")).filter(Number.isFinite); return t.length ? Math.min(...t) : null; };
  return [...(w?.prs ?? []).filter(p => !openPr(p)).map(p => ({ key: p.key, at: when(p.snapshot?.closedAt ?? p.snapshot?.mergedAt) })), ...(w?.excludedStacks ?? []).flatMap(s => s.prs.map(p => ({ key: p.key, at: when(s.excludedAt, p.snapshot?.closedAt ?? p.snapshot?.mergedAt) })))];
}
const NOTHING_RAN = "Nothing ran.";
/** Said whenever a step didn't run: the shell is no way around it. */
const NO_OTHER_WAY = "Another command (gh, gt, glab, the API) isn't allowed to do it either. Go on with your other work.";
export const DO_IT = "Do it", ALLOW_ONCE = "Allow once", NOT_NOW = "Not now", ALWAYS = "Always in this repository";
/** A setting is no single step: it holds until somebody changes it. Said first, since a phone cuts the end, which the title has too. */
const WHY = "The PR workflow doesn't let agents do this by themselves, and you haven't asked for it.";

export class StepGate {
  constructor(private d: StepGateDeps) {}

  /** The pull requests an agent's "it" can be about: its workspace's, and those of the agents above it, whose words count for it too. */
  private async itsPrs(caller: string, holder: Workspace | null, assistant: boolean): Promise<{ own: string[] | null; ended: NonNullable<Known["ended"]>; family?: Above[] }> {
    const family = assistant ? [] : await this.d.family?.(caller).catch(() => []) ?? [];
    return { own: assistant ? null : ownOf(holder), ended: endedOf(holder), ...(family.length ? { family: family.map(f => ({ agent: f.agent, own: ownOf(f.holder), ended: endedOf(f.holder) })) } : {}) };
  }

  /** Whether the setting alone allows it: the developer's own pull requests, and for reviewers only people they saved, named by the call. */
  private async allowed(act: Act, step: PrStep): Promise<boolean> {
    if (step === "reviewers" && (!act.saved || act.filled)) return false;
    for (const t of act.targets) {
      const repo = parsePrKey(t.key)?.repo;
      if (!repo || !stepAllowed(await this.d.workflow(repo), step) || await this.d.mine(t.key) !== true) return false;
    }
    return act.targets.length > 0;
  }

  /** The one repository whose setting would have allowed this act; null where no setting can. */
  private async always(act: Act, step: PrStep): Promise<Always | null> {
    const set = alwaysStep(step), repos = [...new Set(act.targets.map(t => parsePrKey(t.key)?.repo))], repo = repos[0];
    if (!set || !repo || repos.length > 1 || step === "reviewers" && (!act.saved || act.filled)) return null;
    for (const t of act.targets) if (await this.d.mine(t.key) !== true) return null;
    return { repo, step: set };
  }

  async run(caller: string, act: Act, call: Omit<StepArgs, "by"> & { /** A review thread as the agent's dry run showed it. */ saw?: SeenThread }, work: (saw?: (answer: unknown) => void) => Promise<unknown>): Promise<unknown> {
    const step = stepOf(act);
    if (!step) return work();
    if (step === "reply") return this.reply(caller, act, call, work);
    if (await this.allowed(act, step).catch(() => false)) return work();
    const assistant = await this.d.assistant(caller), holder = await this.d.holder(caller).catch(() => null);
    return this.d.word(caller, act, work, { ...await this.itsPrs(caller, holder, assistant), refuse: () => step === "review"
      ? Promise.resolve({ ran: false, why: "Only the developer reviews a pull request.", next: `${NOTHING_RAN} It takes their own words to you, about this pull request and with this text, or they do it on the Pull requests page. ${NO_OTHER_WAY}` })
      : this.always(act, step).catch(() => null).then(always => this.card(caller, holder, { by: caller, ...call }, always)) });
  }

  /**
   * An answer on a review thread, or that thread resolved. By the setting, by what they allowed for this thread, on their
   * word (each thread once, and none that somebody wrote in since); else it is prepared for the card of its pull request.
   */
  private async reply(caller: string, act: Act, call: Omit<StepArgs, "by"> & { saw?: SeenThread }, work: (saw?: (answer: unknown) => void) => Promise<unknown>): Promise<unknown> {
    const key = act.targets[0]!.key, repo = parsePrKey(key)?.repo, thread = String(call.args.thread ?? ""), resolve = act.verb === "resolve", what = resolve ? "resolve" as const : "reply" as const;
    const reopens = resolve && call.args.resolved === false, noting = (by: string) => this.noting(by, act, thread, reopens ? null : { ...call.saw }, String(call.args.body ?? ""), work);
    // Fix only and Off leave comments to people: the tool's own handler says so (server/pr-inbox.ts).
    const flow = repo ? await this.d.workflow(repo).catch(() => null) : null;
    if (flow?.reviewComments && flow.reviewComments !== "reply") return work();
    if (await this.allowed(act, "reply").catch(() => false)) return heard(() => noting("setting")().catch(error => {
      // Taken back while it waited its turn: as if it were asked now.
      if (error instanceof HeldBack && error.off) return this.reply(caller, act, call, work);
      throw error;
    }));
    const given = reopens ? null : await this.d.allows?.(caller, key).catch(() => null), on = given?.threads.find(t => t.id === thread);
    if (given && on && await this.d.answers.use(given.id, key, thread, what, on.last).catch(() => false)) return heard(() => noting(given.id)().catch(async error => {
      if ((error as { posted?: unknown } | null)?.posted === false) await this.d.answers.unused(given.id, thread, what).catch(() => undefined);
      throw error;
    }));
    const assistant = await this.d.assistant(caller), holder = await this.d.holder(caller).catch(() => null);
    const since = await this.d.answers.newest(key, thread).catch(() => null) ?? Infinity;
    const its = await this.itsPrs(caller, holder, assistant), said = (as: Act, refuse: () => Promise<unknown>) => heard(() => this.d.word(caller, as, noting("word"), { ...its, refuse }));
    const no = (why: string, next = "") => Promise.resolve({ ran: false, why, next: [NOTHING_RAN, next, NO_OTHER_WAY].filter(Boolean).join(" ") });
    const prepare = async () => {
      if (reopens) return no("Only the developer reopens a review thread.");
      if (await this.d.mine(key).catch(() => null) !== true) return no("It isn't known to be the developer's own pull request, so no answer is prepared for it.", "It takes their own words to you.");
      if (!holder) return no("Follow-up doesn't follow this workspace, so there is no card for it.", "Tell the developer once, at the end of your turn, what you would answer.");
      return this.d.answers.prepare(caller, holder.id, resolve ? { key, thread, resolve: true } : { key, thread, body: String(call.args.body ?? "") });
    };
    if (reopens) return said(act, prepare);
    // "Answer the comments" is also about resolving what was answered.
    return said({ ...act, part: resolve ? `${thread} resolve` : thread, since }, () => resolve ? said({ ...act, verb: "reply", part: `${thread} resolve`, since }, prepare) : prepare());
  }

  /**
   * The Assistant's reply: on the developer's word for this very text, as before; else on the card with every answer when
   * the pull request is the developer's own. Null from `prepares`: the card that only opens it (server/their-word-gate.ts).
   */
  held(caller: string, act: Act, args: Record<string, unknown>, saw: SeenThread, work: (saw?: (answer: unknown) => void) => Promise<unknown>): Promise<unknown> {
    const key = act.targets[0]!.key, thread = String(args.thread ?? "");
    const prepares = async () => {
      if (await this.d.mine(key).catch(() => null) !== true) return null;
      const holder = await this.d.holder(caller).catch(() => null);
      return holder ? this.d.answers.prepare(caller, holder.id, { key, thread, body: String(args.body ?? "") }) : null;
    };
    return heard(() => this.d.word(caller, act, this.noting("word", act, thread, saw, String(args.body ?? ""), work), { own: null, refuse: prepares }));
  }

  /**
   * It goes out where the presses send too, one at a time, and only while the thread is as the agent saw it (null: reopening
   * a thread, which answers nothing). Then an answer still kept for that thread goes.
   */
  private noting(by: string, act: Act, thread: string, seen: SeenThread | null, body: string, work: (saw?: (answer: unknown) => void) => Promise<unknown>) {
    return async (saw?: (answer: unknown) => void) => {
      const key = act.targets[0]!.key, reply = act.verb === "reply";
      const write = async () => {
        let comment: string | undefined;
        const out = await work(answer => { saw?.(answer); if (reply) comment = (answer as { thread?: { comments?: { id: string }[] } } | null)?.thread?.comments?.at(-1)?.id; });
        return { out, ...(comment ? { comment } : {}) };
      };
      const out = seen ? await this.d.answers.direct(key, thread, { act: reply ? "reply" : "resolve", ...(reply ? { body } : {}), by, saw: seen, ...(by === "setting" ? { may: () => this.allowed(act, "reply") } : {}) }, write) : (await write()).out;
      await this.d.answers.done(key, thread).catch(() => undefined);
      return out;
    };
  }

  /** A change of the settings that would let agents do more: always the developer's press. `more`: what they could do then. */
  async loosen(caller: string, call: Omit<StepArgs, "by">, more: () => Promise<readonly string[]>, work: () => Promise<unknown>): Promise<unknown> {
    let what: readonly string[];
    try { what = await more(); } catch { return { ran: false, why: "Follow-up couldn't read just now what this change lets agents do.", next: `${NOTHING_RAN} Try again in a minute.` }; }
    return what.length ? this.card(caller, await this.d.holder(caller).catch(() => null), { by: caller, ...call }) : work();
  }

  /** The cards one stopped command waits on, for what each press says (server/step-cards-together.ts). */
  async together(caller: string, cards: readonly string[], stuck: boolean): Promise<void> {
    const holder = await this.d.holder(caller).catch(() => null);
    if (holder && cards.some(id => { const q = holder.questions.find(q => q.id === id); return cards.length > 1 || stuck || q?.together; })) await this.d.store.mutateWorkspace(holder.id, w => markTogether(w, cards, stuck));
  }

  private async card(caller: string, holder: Workspace | null, args: StepArgs, always: Always | null = null): Promise<Record<string, unknown>> {
    const why = "The PR workflow doesn't let agents do this by themselves, and the developer hasn't asked for it.";
    if (!holder) return { ran: false, why, next: `${NOTHING_RAN} Follow-up doesn't follow this workspace, so there is no card for it. Tell the developer once, at the end of your turn, what you would do. ${NO_OTHER_WAY}` };
    let frozen: FrozenAct;
    try { frozen = await this.d.freeze(holder.id, args); } catch (error) { return { ran: false, why: (error instanceof Error ? error.message : String(error)).split("\n")[0]!, next: `${NOTHING_RAN} ${NO_OTHER_WAY}` }; }
    const mode = await this.d.mode(), at = new Date(this.d.now?.() ?? Date.now()).toISOString();
    const made = await this.d.store.mutateWorkspace(holder.id, w => {
      const cards = w.questions.filter(q => isStepCard(q) && actsOf(q).some(a => sameStep(a, frozen))), open = cards.find(isOpen);
      if (open) return { id: open.id, open: true };
      // The newest thing the developer decided. A card that closed by itself (the pull request is over, another took its place) decided nothing.
      const when = (q: Question) => q.answer ? Date.parse(q.answer.at) : isDismissed(q) ? Date.parse(q.closed!.at) : null;
      const last = cards.filter(q => when(q) !== null).reduce<Question | null>((a, q) => a && when(a)! > when(q)! ? a : q, null);
      if (last && !last.answer) return { id: last.id, declined: "removed the card for this" };
      if (last?.answer && last.answer.choice !== "A" && !(last.answer.choice === "C" && last.options.some(o => o.always))) return { id: last.id, declined: "already said not now to this" };
      const q = stepCard(w, frozen, caller, mode, at, always);
      w.questions.push(q);
      return { id: q.id, q: structuredClone(q) };
    });
    if (made.q) this.d.asked(caller, holder.id, made.q);
    if (made.declined) return { ran: false, card: made.id, why: `The developer ${made.declined} (${made.id}).`, next: `${NOTHING_RAN} It isn't asked again by itself: it takes their own words to you. ${NO_OTHER_WAY}` };
    return { ran: false, card: made.id, why, next: `Prepared, and nothing ran: the developer has the card (${made.id}). ${CARD_IS_THE_ASK} Go on with your other work; you hear in this chat when they press${args.tool === SHELL_STEP ? ", and then you run the command again" : ""}. Another command (gh, gt, glab, the API) isn't allowed to do it either.` };
  }
}

function stepCard(w: Workspace, act: FrozenAct, caller: string, mode: QuestionMode, at: string, always: Always | null): Question {
  const keys = act.items.map(i => i.key), once = (act.args as Partial<StepArgs>).tool === SHELL_STEP, again = `The agent runs its command again: ${act.label.replace(/^./, c => c.toLowerCase())}.`, pr = keys.length === 1 ? w.prs.find(p => p.key.toLowerCase() === keys[0]!.toLowerCase()) : undefined;
  const title = questionTitle(clipText(`${act.label}?`, QUESTION_ASK_TITLE_MAX)), about = pr?.snapshot?.title;
  return {
    // What every row and message shows beside the buttons is what the press does; why it asks stands under it (`background`).
    id: nextQuestionId(w.questions), title, question: title,
    options: [{ letter: "A", label: once ? ALLOW_ONCE : DO_IT, consequence: clipText(LOOSENS.includes((act.args as Partial<StepArgs>).tool as AgentTool) ? `${STAYS} ${act.label}.` : `${once ? again : `${act.label}.`} Only this, once.`, 600) }, { letter: "B", label: NOT_NOW, consequence: "Nothing happens, and it isn't asked again by itself." },
      ...(always ? [{ letter: "C", label: ALWAYS, consequence: clipText(`${once ? again : "Does it now."} ${alwaysWords(always)}`, 600), always: alwaysSaid(always) }] : [])],
    recommend: null, big: null, background: clipText([about ? `"${about}".` : null, act.detail || null, `An agent would like to do this. ${WHY}`].filter(Boolean).join("\n"), 1900), links: keys.flatMap(k => prKeyUrl(k) ? [{ url: prKeyUrl(k)!, label: clipText(`Open ${k}`, 200) }] : []).slice(0, 10),
    prKey: pr?.key ?? null, taskId: null, taskRevision: null, askedBy: caller, askedAt: at, mode, answer: null, closed: null, via: "ask",
    acts: [{ ...act, letter: "A", state: "held" }, ...(always ? [{ ...act, id: randomUUID(), /* A message in Telegram or Slack says this under the button. */ detail: [act.detail, alwaysWords(always)].filter(Boolean).join(" "), args: { ...act.args, always }, letter: "C", state: "held" as const }] : [])],
  };
}

/** An agent stopped merges and says why: on each one's own record of that stop, or on a new one for those without. An older stop, or one that failed, keeps its own words. */
export function noteStopped(w: Workspace, keys: readonly string[], why: string, now: number, id: string): void {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), is = (a: string) => keys.some(k => same(k, a)), prs = w.prs.filter(p => is(p.key));
  const stops = w.prActions.filter(a => a.kind === "disable_mwr" && a.state === "submitted" && a.prs.every(is) && now - Date.parse(a.createdAt) < 60_000);
  const rest = prs.filter(p => { const own = stops.findLast(a => a.prs.some(k => same(k, p.key))); if (own) own.result = why; return !own; });
  if (rest.length) w.prActions.push({ id, kind: "disable_mwr", prs: rest.map(p => p.key), heads: Object.fromEntries(rest.map(p => [p.key, p.snapshot?.head ?? ""])), createdAt: new Date(now).toISOString(), state: "submitted", result: why });
}

/** What an answer that was held back tells the agent, where the permission for it was given back. */
const heard = (run: () => Promise<unknown>): Promise<unknown> => run().catch(error => { if (error instanceof HeldBack) return error.reply; throw error; });

/** What `AgentActions` needs of the gate (index.server.ts puts it together). */
export type PrSteps = Pick<StepGate, "run" | "loosen" | "held"> & Pick<StepContext, "saved" | "into" | "back"> & {
  /** What a change of the settings lets agents do that they can't now, one line each. */ more(tool: AgentTool, args: unknown): Promise<readonly string[]>;
};

export type Gain = { place: string; steps: (keyof typeof CAN)[] };
/** What agents could do after a change of the workflows and can't now: per known repository, and for the ones nobody picked. */
export function gains(before: PrWorkflowConfig, after: PrWorkflowConfig, repos: Iterable<string>, logins: readonly string[]): Gain[] {
  const places: [string, StepSettings, StepSettings][] = [
    ...[...new Set([...repos, ...Object.keys(before.repos), ...Object.keys(after.repos)].map(repoKey))].map((r): [string, StepSettings, StepSettings] => [r, workflowFor(before, r, logins).workflow, workflowFor(after, r, logins).workflow]),
    ["your own repositories", workflowById(before, before.rule.own), workflowById(after, after.rule.own)], ["every other repository", workflowById(before, before.rule.other), workflowById(after, after.rule.other)],
  ];
  return places.flatMap(([place, was, now]) => {
    const steps = (Object.keys(CAN) as (keyof typeof CAN)[]).filter(s => stepAllowed(now, s) && !stepAllowed(was, s));
    return steps.length ? [{ place, steps }] : [];
  });
}
/** Each gain as a whole sentence, for the card's text. */
export const gainLines = (all: readonly Gain[]): string[] => all.map(g => `In ${g.place}, agents may then ${andList(g.steps.map(s => CAN[s]))} by themselves.`);

/** Each step in a word or two, for a title that names several. */
const SHORT: Readonly<Record<keyof typeof CAN, string>> = { merge: "merge", ready: "mark ready", draft: "turn back into a draft", reviewers: "ask for reviews", comment: "comment", labels: "label", assignees: "assign", retarget: "change the base", close: "close", reply: "answer reviews" };
/** One switch of Settings sets both, so the title says the first. */
const WITH: Partial<Record<keyof typeof CAN, keyof typeof CAN>> = { draft: "ready", assignees: "labels" };
/**
 * The title of a card that lets agents do more: every step in a word or two, and where. One that would be cut says how
 * many instead, merging always by name; the card's text has each in full (`gainLines`).
 */
export function gainsTitle(all: readonly Gain[], other: boolean): string {
  const has = new Set(all.flatMap(g => g.steps)), steps = (Object.keys(SHORT) as (keyof typeof CAN)[]).filter(s => has.has(s) && !(WITH[s] && has.has(WITH[s]!))).map(s => SHORT[s]);
  const same = all.every(g => g.steps.join() === all[0]!.steps.join()), many = `${all.length} places`, named = andList(all.map(g => g.place)), too = other ? ", and change other settings" : "";
  const merges = has.has("merge"), counted = steps.length < 3 ? andList(steps) : merges ? `merge and take ${steps.length - 1} other steps` : `take ${steps.length} steps`;
  const wheres = same ? [named, ...(all.length > 1 ? [many] : [])] : [many], room = QUESTION_ASK_TITLE_MAX - 1;
  for (const can of new Set([andList(steps), counted])) for (const where of wheres) for (const end of new Set([too, ""])) { const title = `Let agents ${can} in ${where}${end}`; if (title.length <= room && (end === too || can === counted)) return title; }
  // Only a very long name gets here: it is shortened, never what the press allows.
  return `Let agents ${counted} in ${clipText(wheres.at(-1)!, room - `Let agents ${counted} in `.length)}`;
}
/** What the card of a changed workflow says: the title in short, then every step in full, and what else changes. */
export function gainsSaid(said: Said, all: readonly Gain[], words: Pick<WorkflowWords, "besides" | "other">): Said {
  return { ...said, label: gainsTitle(all, words.other), detail: [...gainLines(all), words.besides && `${words.besides}.`, said.detail].filter(Boolean).join(" ") };
}

type Dry = { reply: Record<string, any>; run(began: () => void): Promise<unknown> };
const reasons = (reply: Record<string, any>): string => {
  const said = [...(reply.blockers ?? []), ...(reply.rows ?? []).flatMap((r: any) => r.blockers ?? []), ...(reply.prs ?? []).flatMap((p: any) => p.blockers ?? []), ...(reply.before?.refused ?? []).map((r: any) => `${r.key}: ${r.why}`)];
  return [...new Set(said.map(String))].slice(0, 3).join(" ") || "There is nothing left to do here.";
};
/** What the press of a step's card does, planned anew: the same tool as the agent's, in the worker's words. */
export async function stepPlan({ by, tool, args, always }: StepArgs, d: { /** Saves an "Always". */ always(change: ReturnType<typeof alwaysChange>): Promise<unknown>; dry(by: string, tool: AgentTool, args: Record<string, unknown>): Promise<Dry>; context: StepContext; heads(): Promise<ReadonlyMap<string, string | null>>; setting(tool: AgentTool, args: Record<string, unknown>, reply: Record<string, any>): Promise<Said | string> }): Promise<Dry> {
  if (tool === SHELL_STEP) throw new Error("A shell step is planned by server/pr-shell-guard.ts.");
  const { reply, run } = await d.dry(by, tool, args), no = (why: string): Dry => ({ reply: { why }, run });
  if (!reply.planId) return no(reasons(reply));
  if (LOOSENS.includes(tool)) {
    const said = await d.setting(tool, args, reply);
    return typeof said === "string" ? no(said) : { reply: { said }, run: async began => { await run(began); return { results: said.items.map(i => ({ key: i.key, state: "done" })) }; } };
  }
  const input = tool === "add_reviewers" ? { rows: reply.rows.filter((r: any) => !r.blockers.length) }
    : tool === "merge" || tool === "enable_merge_when_ready" ? { prs: (reply.scope === "target" ? reply.prs.slice(-1) : reply.prs).map((p: any) => p.key), top: reply.target } : reply.change;
  const built = await stepAct(tool, input, d.context);
  if ("stop" in built) return no(built.stop);
  if (!built.act) return no(reasons(reply));
  const act = built.act, heads = new Map<string, string | null>([...await d.heads(), ...(reply.before?.runs ?? []).map((r: any): [string, string | null] => [r.key, r.head ?? null])]), said = stepSaid(act, heads);
  if (act.verb === "ask-review" && act.filled) said.detail = [said.detail, `The agent named nobody. A suggestion: ${act.saved ? "the reviewers you saved." : "who was asked last there."}`].filter(Boolean).join(" ");
  if (always) said.detail = [said.detail, alwaysWords(always)].filter(Boolean).join(" ");
  return { reply: { said }, run: async began => {
    // The setting first: when it can't be saved, the step isn't taken either, so the press is never half of what it said.
    if (always) await d.always(alwaysChange(always));
    const out = await run(began) as Record<string, any> | null;
    return Array.isArray(out?.results) || !out?.state ? out : { ...out, results: act.targets.map(t => ({ key: t.key, state: out.state, result: out.result })) };
  } };
}
