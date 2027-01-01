import { clipText } from "../shared/clip-text";
import { andList } from "../shared/dispatch";
import { stepAllowed, STEP_CAN as CAN, type StepSettings } from "../shared/pr-steps";
import { QUESTION_ASK_TITLE_MAX } from "../shared/questions";
import { repoKey } from "../shared/reviewers";
import { workflowById, workflowFor, type PrWorkflowConfig, type SetPrWorkflowInput } from "../shared/workflows";
import { afterChange, SWITCH_CAN, workflowWords, type Workflows, type WorkflowWords } from "./workflow-words";

/**
 * What a change of how pull requests ship lets agents do by themselves that they can't now, and the card that asks for
 * it (a-pr-step-needs-permission): one short title, the steps as a list once for the places that get the same, and
 * repositories as a count. What the press is held to stays whole in the act (`WorkflowWords.exact`).
 */
type Can = keyof typeof CAN;
export type Gain = {
  place: string; steps: Can[];
  /** A repository that only follows the rule: the rule's own place says it. */ by?: "own" | "other";
};
const OWN = "your own repositories", OTHER = "every other repository", RULE = { own: OWN, other: OTHER };

/** What agents could do after a change of the workflows and can't now: per known repository, and for the ones nobody picked. */
export function gains(before: PrWorkflowConfig, after: PrWorkflowConfig, repos: Iterable<string>, logins: readonly string[]): Gain[] {
  const places: [string, StepSettings, StepSettings, Gain["by"]?][] = [
    ...[...new Set([...repos, ...Object.keys(before.repos), ...Object.keys(after.repos)].map(repoKey))].map((r): [string, StepSettings, StepSettings, Gain["by"]?] => {
      const now = workflowFor(after, r, logins), by = now.from === "repo" ? undefined : now.from;
      return [r, workflowFor(before, r, logins).workflow, now.workflow, by];
    }),
    [OWN, workflowById(before, before.rule.own), workflowById(after, after.rule.own)], [OTHER, workflowById(before, before.rule.other), workflowById(after, after.rule.other)],
  ];
  return places.flatMap(([place, was, now, by]) => {
    const steps = (Object.keys(CAN) as Can[]).filter(s => stepAllowed(now, s) && !stepAllowed(was, s));
    return steps.length ? [{ place, steps, ...(by ? { by } : {}) }] : [];
  });
}

/** Steps as an agent does them; one switch of Settings that sets both is said once. */
const phrases = (steps: readonly Can[]): string[] => (Object.keys(CAN) as Can[]).filter(s => steps.includes(s)).flatMap(s => {
  const both = s === "ready" || s === "draft" ? ["ready", "draft"] : s === "labels" || s === "assignees" ? ["labels", "assignees"] : [];
  return both.length && both.every(b => steps.includes(b as Can)) ? s === both[0] ? [SWITCH_CAN[s]] : [] : [CAN[s]];
});
const NAMED = 3, NAMES_ROOM = 90;
/** A few names and how many more; only how many where even those are long. */
const few = (repos: readonly string[]): string => {
  if (repos.length <= NAMED && andList(repos).length <= NAMES_ROOM) return andList(repos);
  const some = repos.slice(0, NAMED - 1), names = `${repos.length} repositories (${some.join(", ")} and ${repos.length - some.length} more)`;
  return repos.length === 1 ? repos[0]! : names.length <= NAMES_ROOM && repos.length > NAMED ? names : `${repos.length} repositories`;
};
/** Where: the rule's places by their name, with how many repositories that is now, and the others beside them. */
function places(all: readonly Gain[], short = false): string {
  const rules = all.filter(g => g.place === OWN || g.place === OTHER), has = (by: Gain["by"]) => !!by && rules.some(g => g.place === RULE[by]);
  const under = (rule: string) => all.filter(g => g.by && RULE[g.by] === rule).length, repos = all.filter(g => !rules.includes(g) && !has(g.by)).map(g => g.place);
  const said = rules.map(g => under(g.place) && !short ? `${g.place} (${under(g.place)} now)` : g.place);
  return andList([...said, ...(repos.length ? [said.length && repos.length > 1 ? `${repos.length} ${under(OWN) || under(OTHER) || said.length ? "more " : ""}repositories` : few(repos)] : [])]);
}
const byGain = (all: readonly Gain[]): Gain[][] => { const groups = new Map<string, Gain[]>(); for (const g of all) { const id = g.steps.join(); groups.set(id, [...groups.get(id) ?? [], g]); } return [...groups.values()]; };
/** Each group of places with the same gain as a whole sentence. */
export const gainLines = (all: readonly Gain[]): string[] => byGain(all).map(of => `In ${places(of)}, agents may then ${andList(of[0]!.steps.map(s => CAN[s]))} by themselves.`);
const listOf = (head: string, steps: readonly Can[]) => [head, ...phrases(steps).map(l => `- ${l[0]!.toUpperCase()}${l.slice(1)}`)].join("\n");
/** More than this in one place reads better as a list. */
const IN_A_LINE = 3;
/** The gains for a card's text: a sentence for a step or two, else a list for each group of places. */
function gainText(all: readonly Gain[], room: number): string {
  const groups = byGain(all);
  if (groups.length === 1 && phrases(all[0]!.steps).length <= IN_A_LINE) return gainLines(all)[0]!;
  const whole = groups.map(of => listOf(`In ${places(of)}, agents then do this without asking you:`, of[0]!.steps)).join("\n");
  if (whole.length <= room) return whole;
  // Places that each get something else: all of it once, for all of them.
  return listOf(`In ${places(all, true)}, agents then do all of this without asking you, where they couldn't yet:`, all.flatMap(g => g.steps));
}

/** Each step in a word or two, for a title that names several. */
const SHORT: Readonly<Record<Can, string>> = { merge: "merge", ready: "mark ready", draft: "turn back into a draft", reviewers: "ask for reviews", comment: "comment", labels: "label", assignees: "assign", retarget: "change the base", close: "close", reply: "answer reviews" };
/** One switch of Settings sets both, so the title says the first. */
const WITH: Partial<Record<Can, Can>> = { draft: "ready", assignees: "labels" };
/**
 * The title of a card that lets agents do more: up to three steps by name, and where. More of them are "handle pull
 * requests", with merging always by name; the card's text has each (`gainsSaid`).
 */
export function gainsTitle(all: readonly Gain[], other: boolean): string {
  const has = new Set(all.flatMap(g => g.steps)), steps = (Object.keys(SHORT) as Can[]).filter(s => has.has(s) && !(WITH[s] && has.has(WITH[s]!))).map(s => SHORT[s]);
  const many = steps.length > IN_A_LINE, what = many ? `handle ${has.has("merge") ? "and merge " : ""}your pull requests` : andList(steps);
  const too = other ? ", and change other settings" : "", room = QUESTION_ASK_TITLE_MAX - 1, where = places(all, true);
  for (const at of all.length > 1 ? [where, `${all.length} places`] : [where]) for (const tail of other ? [too, ""] : [""]) {
    const title = `Let agents ${what} in ${at}${tail}`;
    if (title.length <= room) return title;
  }
  // Only a very long name gets here: it is shortened, never what the press allows.
  return `Let agents ${what} in ${clipText(where, room - `Let agents ${what} in `.length)}`;
}

/** What an option's label and the text under it can hold (shared/questions.ts), and what else changes gets of that text at least. */
const LABEL_MAX = 200, DETAIL_MAX = 600, REST_ROOM = 170;
/** Texts one after the other. What follows a list starts a paragraph of its own, or it would read as the end of the last line. */
export const textsOf = (parts: readonly (string | null | undefined)[], between = " "): string => parts.filter((p): p is string => !!p).reduce((all, p) => all ? `${all}${/(?:^|\n)- [^\n]*$/.test(all) ? "\n\n" : between}${p}` : p, "");
/** Said when not even the names of what else changes fit. The longest list of steps leaves room for it. */
const ALSO = "Also changes other settings.";
/** What the card of a changed workflow says: the title in short, then every step, and what else changes. */
export function gainsSaid<S extends { label: string; detail?: string }>(said: S, all: readonly Gain[], words: Pick<WorkflowWords, "besides" | "other" | "rest">): S {
  const text = gainText(all, DETAIL_MAX - REST_ROOM), besides = words.besides && `${words.besides}.`, room = DETAIL_MAX - text.length - 2;
  // As much of it as there is room for: everything, what changes in words, or by its name.
  const more = [[besides, said.detail], [besides, ...words.rest.map(r => r.text)], [besides, words.rest.length ? `Also changes: ${andList([...new Set(words.rest.map(r => r.name))])}.` : ""], words.rest.length ? [clipText(besides, room - ALSO.length - 1), ALSO] : [clipText(besides, room)]].map(l => l.filter(Boolean).join(" "));
  return { ...said, label: gainsTitle(all, words.other), detail: textsOf([text, more.find(l => l.length <= room)]) };
}
/** The words of a change on any other card: its own while they fit, else those of what it lets agents do more. */
export function workflowSaid(change: SetPrWorkflowInput, at: Workflows): WorkflowWords | null | string {
  const words = workflowWords(change, at);
  if (!words || typeof words === "string" || (words.label.length <= LABEL_MAX && words.detail.length <= DETAIL_MAX)) return words;
  const all = gains(at.config, afterChange(change, at), [], at.logins);
  if (all.length) return gainsSaid(words, all, words);
  // It lets them do no more: what it does, and what of it changes.
  const names = [...new Set(words.rest.map(r => r.name))], changes = words.rest.map(r => r.text).join(" ");
  return { ...words, label: clipText(words.label, LABEL_MAX), detail: changes.length <= DETAIL_MAX ? changes : clipText(`Changes: ${andList(names)}.`, DETAIL_MAX) };
}
