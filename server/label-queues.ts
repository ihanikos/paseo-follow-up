import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cacheAge } from "../shared/cache-age";
import { clipText } from "../shared/clip-text";
import { forgeOf } from "../shared/forge";
import { lazySchema } from "../shared/lazy-schema";
import { LIKELY_LABELS_MAX, queueOthersSchema, repoQueueSchema, type QueueOthers, type RepoLabel, type RepoQueue } from "../shared/merge-queue";
import { repoKey } from "../shared/reviewers";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";
import { enforced } from "./pr-approvals";
import { ReadBackoff } from "./read-backoff";
import { saysMerging, wordsOf } from "./their-word";
import { WriteBehind } from "./write-behind";

/**
 * How a repository that merges by a label is recognised (invariant 1234, docs/prs.md#label-queues): from the rule on
 * its main branch and from the PRs that landed there, never from a label's name alone, and never against it. One read per repository, made
 * only for one whose main takes pushes from an app only, kept in label-queues.json.
 *
 * A label is used without asking only when nothing is left to guess (`detectQueue`); otherwise the repository reads as
 * "merges another way" and Settings lists the likely labels for the developer to pick. A guessed label is never added.
 */

type Node = Record<string, any>;

/** Landed stacks a label must cover, every one of them, before it is used without the developer's word. */
export const SURE_STACKS = 5;
/** An unsure answer is read again after this long, a sure one after `SURE_MS`: a repository may rename or replace its label. */
export const UNSURE_MS = 24 * 3600_000;
export const SURE_MS = 7 * 24 * 3600_000;
/** Graphite merges through its own app: a main only it may push to works as Follow-up already merges there. */
const GRAPHITE_APPS = new Set(["graphite-app", "graphite-app-dev"]);

const PR = `number baseRefName headRefName labelled:timelineItems(last:30,itemTypes:[LABELED_EVENT,BASE_REF_CHANGED_EVENT]){nodes{__typename ...on LabeledEvent{label{name} actor{__typename}} ...on BaseRefChangedEvent{previousRefName}}}
commits(last:1){nodes{commit{statusCheckRollup{contexts(first:50){nodes{__typename ...on CheckRun{name checkSuite{app{slug}}}}}}}}}`;
/** The labels one read brings. */
const LABELS_READ = 100;
export const DETECT_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
defaultBranchRef{name rules(first:100){nodes{type repositoryRuleset{enforcement bypassActors(first:20){nodes{actor{__typename ...on App{slug}} organizationAdmin repositoryRoleName bypassMode}}}}}}
labels(first:${LABELS_READ}){nodes{name description}}
landed:pullRequests(states:[MERGED],first:20,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{mergedAt mergedBy{__typename login} ${PR}}}
open:pullRequests(states:[OPEN],first:20,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${PR}}}}}`;

/** Whether a branch's rules let only named bypassers push to it (`UPDATE`): what a full read already knows, for free. */
export const pushRestricted = (ref: Node | null | undefined): boolean => (ref?.rules?.nodes ?? []).some((r: Node) => r?.type === "UPDATE" && enforced(r));

export const detectionSchema = lazySchema(() => z.object({
  at: z.number(),
  /** Null: nothing beyond what Follow-up already reads (people or Graphite merge there). */
  queue: repoQueueSchema.nullable(),
  /** Labels that may be the queue's, best first, for Settings' list. Never added by Follow-up. */
  likely: z.array(z.string().max(100)).max(LIKELY_LABELS_MAX).default([]),
  /**
   * Every label whose own words say it merges, whatever queue was found. Only what asks before a label goes on reads them
   * (`mergeLabels`). A new rule for the words takes a new name here, so what an older one kept is read anew: `says` was one.
   */
  merging: z.array(z.string().max(100)).max(LABELS_READ).optional(),
  /** The same for its other two labels: needs a person, fast-track. */
  others: queueOthersSchema.optional(),
}));
export type Detection = z.infer<typeof detectionSchema>;

const NOT_ENTERS = /\b(do not|don'?t|never|block|blocked|blocks|conflicts?|hold|wip|failed|failing|needs?|must act)\b/i;
/** How plainly a label says it merges the PR: 0 when it doesn't, or says it stops one. */
function saysMerges(l: RepoLabel): number {
  const name = wordsOf(l.name), description = wordsOf(l.description);
  if (!name.trim() || NOT_ENTERS.test(name) || NOT_ENTERS.test(description)) return 0;
  return (saysMerging(description) ? 2 : 0) + (saysMerging(name) ? 1 : 0);
}
/** The labels a person would try first, by what they say they do: a description outranks a name. */
export function likelyLabels(labels: readonly RepoLabel[], max = LIKELY_LABELS_MAX, scoreOf = saysMerges): string[] {
  return labels.flatMap((l, at) => {
    const score = scoreOf(l);
    return score ? [{ name: l.name, score, at }] : [];
  }).sort((a, b) => b.score - a.score || a.at - b.at).slice(0, max).map(l => clipText(l.name, 100));
}

/** The labels to ask about before one goes on: every one that says it merges. Only a name that says it stops a merge takes it out: a description says other things besides, and asking once too often does no harm. */
const mergingLabels = (labels: readonly RepoLabel[]): string[] => likelyLabels(labels, LABELS_READ, l => NOT_ENTERS.test(wordsOf(l.name)) || !(saysMerging(l.name) || saysMerging(l.description)) ? 0 : 1);

const PERSON = /\b(needs? (a |an )?(human|person|you|attention|author|action|fix)|must act|failed|failing|stuck|ejected|kicked)\b/i;
const FAST = /\b(fast ?track|jumps?|front of|skip the line|expedite|urgent|priority|first)\b/i;
/** Labels that may be the queue's other two, by the same words of theirs: a suggestion to pick, never used unpicked. */
export function likelyOthers(labels: readonly RepoLabel[]): QueueOthers {
  const said = (l: RepoLabel) => `${l.name} ${l.description ?? ""}`.replace(/[_:/-]+/g, " ");
  const pick = (re: RegExp) => labels.filter(l => l.name?.trim() && re.test(said(l)) && saysMerging(said(l))).slice(0, LIKELY_LABELS_MAX).map(l => clipText(l.name, 100));
  return { needsYou: pick(PERSON), fast: pick(FAST) };
}

const botOf = (pr: Node): string | null => pr?.mergedBy?.__typename === "Bot" && typeof pr.mergedBy.login === "string" ? pr.mergedBy.login.replace(/\[bot\]$/, "") : null;
const eventsOf = (pr: Node): Node[] => pr?.labelled?.nodes ?? [];
/** Labels a person put on the PR; one an app added is its output, not the way in. */
const personLabels = (pr: Node): string[] => eventsOf(pr).flatMap(e => e?.__typename === "LabeledEvent" && e.actor?.__typename === "User" && typeof e.label?.name === "string" ? [e.label.name] : []);
/** The branches a PR sat on: its base now, and every base it had (landing moves a stacked PR onto main). */
const basesOf = (pr: Node): string[] => [pr.baseRefName, ...eventsOf(pr).flatMap(e => typeof e?.previousRefName === "string" ? [e.previousRefName] : [])];
const checksOf = (pr: Node, app: string): string[] => [...new Set<string>((pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []).flatMap((c: Node) => c?.checkSuite?.app?.slug === app && typeof c.name === "string" ? [c.name] : []))];

/**
 * The app that owns main: the only one its rule lets push, or, where the rule doesn't show who may (GitHub shows that to
 * admins), or people may too, the bot that merged its newest PRs. Null: people or Graphite merge there.
 */
function owningApp(rules: readonly Node[], landed: readonly Node[], trunk: string): string | null {
  const actors = rules.flatMap(r => r.repositoryRuleset?.bypassActors?.nodes ?? []);
  const apps = [...new Set<string>(actors.flatMap((a: Node) => a?.actor?.__typename === "App" && typeof a.actor.slug === "string" ? [a.actor.slug] : []))];
  const people = actors.some((a: Node) => a && a.actor?.__typename !== "App" && a.bypassMode !== "PULL_REQUEST");
  const newest = landed.filter(p => p.baseRefName === trunk && p.mergedBy).slice(0, 3).map(botOf);
  // People who may bypass the rule on a PR merge there themselves when the newest merges are theirs.
  const onPrs = actors.some((a: Node) => a && a.actor?.__typename !== "App" && a.bypassMode === "PULL_REQUEST") && newest.length === 3 && newest.every(b => !b);
  if (apps.length === 1 && !people && !onPrs) return GRAPHITE_APPS.has(apps[0]!) ? null : apps[0]!;
  const app = newest[0];
  if (newest.length < 3 || !app || newest.some(b => b !== app) || GRAPHITE_APPS.has(app)) return null;
  return !apps.length || apps.includes(app) ? app : null;
}

/**
 * The queue a repository's own rule and history show. Null: nothing new (as before). Kind "other": main takes pushes from
 * an app only, and how to ask it isn't certain. Kind "label" only when all of it holds: the app that owns main is known,
 * it landed at least SURE_STACKS stacks, it keeps one check on them, and exactly one label, put on by people, is on every
 * one of them (on the PR, or on a PR above it in its stack, which may still be open), and its name or description says
 * it merges: one that is only always there ("reviewed") may have nothing to do with it, and is listed first instead.
 * `before`: a sure answer read again. It outlives a PR that landed otherwise while the label is still there and on
 * most of the newest stacks.
 */
export function detectQueue(repository: Node | null | undefined, before: RepoQueue | null = null): Omit<Detection, "at"> {
  return { ...queueIn(repository, before), merging: mergingLabels((repository?.labels?.nodes ?? []).filter((l: Node) => typeof l?.name === "string")) };
}
function queueIn(repository: Node | null | undefined, before: RepoQueue | null): Omit<Detection, "at" | "merging"> {
  const none = { queue: null, likely: [] };
  const trunk = repository?.defaultBranchRef?.name;
  const rules = (repository?.defaultBranchRef?.rules?.nodes ?? []).filter((r: Node) => r?.type === "UPDATE" && enforced(r));
  if (typeof trunk !== "string" || !rules.length) return none;
  const landed: Node[] = (repository!.landed?.nodes ?? []).filter(Boolean).sort((a: Node, b: Node) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
  const open: Node[] = (repository!.open?.nodes ?? []).filter(Boolean);
  const app = owningApp(rules, landed, trunk);
  if (!app) return none;
  const labels: RepoLabel[] = (repository!.labels?.nodes ?? []).filter((l: Node) => typeof l?.name === "string");
  const names = [...new Set([...landed, ...open].flatMap(p => checksOf(p, app)))];
  const check = names.length === 1 ? { check: clipText(names[0]!, 100) } : {};
  const other = { queue: { kind: "other" as const, label: null, ...check, from: "rules" as const }, likely: likelyLabels(labels), others: likelyOthers(labels) };

  // What this app landed: the PR it merged, and the ones under it, which GitHub shows as merged by nobody.
  const everyone = [...landed, ...open];
  const above = (p: Node) => everyone.find(q => q !== p && basesOf(q).includes(p.headRefName));
  const byApp = landed.filter(p => botOf(p) === app);
  if (!byApp.length || !names.length) return other;
  const since = Math.min(...byApp.map(p => Date.parse(p.mergedAt)));
  const mine = landed.filter(p => botOf(p) === app || !p.mergedBy && Date.parse(p.mergedAt) >= since);
  let shared: string[] | null = null;
  const stacks = new Map<Node, Set<string>>(); // a stack is named by its top PR
  for (const p of mine) {
    const on = new Set(personLabels(p)); const seen = new Set<Node>([p]);
    let top = p;
    for (let q = above(p); q && !seen.has(q); q = above(q)) { seen.add(q); top = q; for (const l of personLabels(q)) on.add(l); }
    stacks.set(top, new Set([...stacks.get(top) ?? [], ...on]));
    shared = (shared ?? [...on]).filter(l => on.has(l));
  }
  const exists = ((shared ?? []) as string[]).filter(l => labels.some(x => x.name === l));
  // Every PR under another had the label itself: one label on the top may not land them (the setting says which).
  const under = mine.filter(p => !stacks.has(p));
  if (under.length && exists.length === 1 && under.every(p => personLabels(p).includes(exists[0]!))) return other;
  if (before?.kind === "label" && before.label && !!before.check && names.includes(before.check) && labels.some(l => l.name === before.label)) {
    const newest = [...stacks.values()].slice(0, SURE_STACKS);
    if (newest.length && newest.filter(on => on.has(before.label!)).length * 2 > newest.length) return { queue: before, likely: [], others: likelyOthers(labels) };
  }
  if (stacks.size < SURE_STACKS || exists.length !== 1 || !("check" in check) || !mine.filter(p => botOf(p) === app).every(p => checksOf(p, app).length)) return other;
  if (!saysMerges(labels.find(l => l.name === exists[0])!)) return { ...other, likely: [...new Set([clipText(exists[0]!, 100), ...other.likely])].slice(0, LIKELY_LABELS_MAX) };
  return { queue: { kind: "label", label: exists[0]!, ...check, from: "history" }, likely: [], others: likelyOthers(labels) };
}

const fileSchema = lazySchema(() => z.object({ version: z.literal(1), repos: z.record(z.string(), detectionSchema) }));

export class LabelQueues {
  private repos = new Map<string, Detection>();
  private loaded: Promise<void> | null = null;
  private inflight = new Map<string, Promise<RepoQueue | null>>();
  private backoff: ReadBackoff;
  readonly persist: WriteBehind<z.infer<typeof fileSchema>>;
  /** Called when a repository's answer changed, so a page drawn from the old one reads again. */
  onChanged: (repo: string) => void = () => undefined;
  /** Reads made, for tests. */
  reads = 0;
  constructor(private directory: string, private api: Pick<GithubApi, "graphql">, private now: () => number = Date.now) {
    this.backoff = new ReadBackoff(now);
    this.persist = new WriteBehind({ path: join(directory, "label-queues.json"), encode: v => JSON.stringify(v) });
  }
  load(): Promise<void> {
    return this.loaded ??= readFile(join(this.directory, "label-queues.json"), "utf8").then(text => {
      for (const [key, d] of Object.entries(fileSchema.parse(JSON.parse(text)).repos)) if (!this.repos.has(key)) this.repos.set(key, d);
    }).catch(() => undefined);
  }
  flush(): Promise<void> { return this.persist.flush(); }
  /** What is known without a read; null when nothing is. */
  known(repo: string): RepoQueue | null { return this.repos.get(repoKey(repo))?.queue ?? null; }
  likely(repo: string): string[] { return this.repos.get(repoKey(repo))?.likely ?? []; }
  /** Whether this repository was ever read, whatever the answer was (Check again reads those anew). */
  asked(repo: string): boolean { return this.repos.has(repoKey(repo)); }
  others(repo: string): QueueOthers | null { return this.repos.get(repoKey(repo))?.others ?? null; }
  private fresh(repo: string): boolean {
    const d = this.repos.get(repoKey(repo));
    return !!d && cacheAge(this.now(), d.at) < (d.queue?.kind === "label" ? SURE_MS : UNSURE_MS);
  }
  /** Its rules no longer name an app: what was known is over. */
  forget(repo: string): void {
    const d = this.repos.get(repoKey(repo));
    if (!d?.queue) return;
    this.repos.delete(repoKey(repo));
    this.persist.set({ version: 1, repos: Object.fromEntries(this.repos) });
    this.onChanged(repo);
  }
  /** Reads a repository behind the caller unless its answer is current: a page never waits on it. */
  want(repo: string): void { void this.detect(repo).catch(() => undefined); }
  /** A repository's queue, read when it isn't known (or `again`). A failed read keeps what is known and rests. */
  async detect(repo: string, again = false): Promise<RepoQueue | null> {
    if (forgeOf(repo) !== "github") return null;
    await this.load();
    const key = repoKey(repo);
    if (!again && this.fresh(repo)) return this.known(repo);
    const running = this.inflight.get(key); if (running) return running;
    if (!again && this.backoff.resting(key)) return this.known(repo);
    const work = this.read(repo, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, work);
    return work;
  }
  /** The labels that merge there, or say they may, read now unless the answer is current; null when it can't be. */
  async mergeLabels(repo: string): Promise<{ merge: string[]; fast: string[]; /** An app merges there, and which label it reads is a guess. */ unsure: boolean } | null> {
    if (forgeOf(repo) !== "github") return { merge: [], fast: [], unsure: false };
    await this.load();
    const before = this.repos.get(repoKey(repo));
    // One kept from before these words were read is read anew, unless a read that failed still rests.
    const queue = await this.detect(repo, !!before && !before.merging && !this.backoff.resting(repoKey(repo))), merging = this.repos.get(repoKey(repo))?.merging;
    return this.fresh(repo) && merging ? { merge: [...queue?.label ? [queue.label] : [], ...this.likely(repo), ...merging], fast: [...queue?.fast ? [queue.fast] : [], ...this.others(repo)?.fast ?? []], unsure: queue?.kind === "other" } : null;
  }
  private async read(repo: string, key: string): Promise<RepoQueue | null> {
    const [owner, name] = repo.split("/");
    try {
      this.reads++;
      const payload = await withGithub({ path: "branch-rules" }, () => this.api.graphql(repo, DETECT_QUERY, { owner, name }));
      const repository = payload?.data?.repository;
      // Who may bypass a rule is the admins' to see: an error there alone still leaves the merges to read.
      if (!repository?.defaultBranchRef || !repository.landed) throw new Error("Repository unavailable");
      const found = detectQueue(repository, this.known(repo));
      const before = JSON.stringify(this.known(repo));
      this.repos.set(key, { at: this.now(), ...found });
      this.backoff.succeeded(key);
      this.persist.set({ version: 1, repos: Object.fromEntries(this.repos) });
      if (JSON.stringify(found.queue) !== before) this.onChanged(repo);
      return found.queue;
    } catch (error) {
      this.backoff.failed(key, error);
      return this.known(repo);
    }
  }
}
