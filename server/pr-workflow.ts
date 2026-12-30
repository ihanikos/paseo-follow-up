import { access, constants, readFile, stat } from "node:fs/promises";
import { NO_QUEUE, resolveQueue, type MergeQueueSetting, type QueueOthers, type RepoQueue } from "../shared/merge-queue";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { graphiteAuthToken } from "./graphite";
import { WriteBehind } from "./write-behind";
import { repoKey } from "../shared/reviewers";
import {
  commandName, detect, resolveWorkflow, workspaceReviewComments, type ReviewComments,
  repoReview, reviewRules, setReviewRules, type AgentMode, type AgentWorkflow, type Detection, type PrWorkflow, type ReviewFix,
} from "../shared/pr-workflow";
import {
  configReviewRules, emptyPrWorkflowConfig, normalise, parseConfig, prWorkflowConfigSchema, repoSetting, reviewCommentsFor, reviewFixFor, workflowById, workflowFor,
  type PrWorkflowConfig, type PrWorkflowView, type RepoWorkflowView,
} from "../shared/workflows";
import { cacheAge } from "../shared/cache-age";
import { forgeOf } from "../shared/forge";
import { stepAllowed } from "../shared/pr-steps";

/**
 * The PR workflow setting (`pr-workflow.json`, owner-only, next to state.json) and its auto-detection. Detection
 * reads only the filesystem: PATH for a `gt` executable, Graphite's saved sign-in, and the repository's git directory
 * for `.graphite_repo_config` (what `gt init` writes). It never runs gt, and it caches for ten minutes; Settings'
 * "Check again" refreshes it.
 */
export type Probe = {
  gtInstalled(): Promise<boolean>;
  signedIn(): Promise<boolean>;
  initialised(path: string): Promise<boolean>;
};
const exists = (path: string, mode = constants.F_OK) => access(path, mode).then(() => true, () => false);
export const fsProbe = (environment: NodeJS.ProcessEnv = process.env): Probe => ({
  async gtInstalled() {
    for (const dir of (environment.PATH ?? "").split(delimiter)) if (dir && await exists(join(dir, "gt"), constants.X_OK)) return true;
    return false;
  },
  async signedIn() {
    return (await graphiteAuthToken(environment)) !== null;
  },
  async initialised(path) {
    const common = await gitCommonDir(path);
    return !!common && exists(join(common, ".graphite_repo_config"));
  },
});
/** The shared git directory for a checkout or a worktree, read from `.git` without running git. */
export async function gitCommonDir(path: string): Promise<string | null> {
  const dotGit = join(path, ".git");
  const info = await stat(dotGit).catch(() => null);
  if (!info) return null;
  if (info.isDirectory()) return dotGit;
  const gitdir = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8").catch(() => ""))?.[1]?.trim();
  if (!gitdir) return null;
  const worktree = isAbsolute(gitdir) ? gitdir : resolve(path, gitdir);
  const common = (await readFile(join(worktree, "commondir"), "utf8").catch(() => "")).trim();
  return common ? (isAbsolute(common) ? common : resolve(worktree, common)) : worktree;
}

export const REVIEW_FIX_SEED = "/fix-pr";
/** Where an existing install already keeps a /fix-pr skill or command. */
export async function hasFixPr(claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")): Promise<boolean> {
  return await exists(join(claudeHome, "commands", "fix-pr.md")) || await exists(join(claudeHome, "skills", "fix-pr", "SKILL.md"));
}

type Detected = { at: number; workflow: PrWorkflow; reason: string; path: string | null };
/** How long one detect pass's checkout map is reused: a pass over every repository takes well under this. */
export const PATHS_PASS_MS = 30_000;
export class PrWorkflowStore {
  private tail: Promise<unknown> = Promise.resolve();
  private cached: PrWorkflowConfig | null = null;
  private machine: { at: number; gtInstalled: boolean; signedIn: boolean } | null = null;
  private detected = new Map<string, Detected>();
  /**
   * Repository (owner/name, lowercase) -> local checkouts to look at, best first: the Paseo project's root, then the
   * working directories of tracked workspaces with PRs there (a repository often has no project registered). Set by the server.
   */
  paths: () => Promise<Map<string, string[]>> = async () => new Map();
  /**
   * One `paths()` per detect pass: repositories detected together (an observe loop, `warm`) share one map, so the
   * pass reads Paseo's project list once (concurrent-readers-share-one-request). Kept briefly after it settles.
   */
  private pathsRead: { at: number; value: Promise<Map<string, string[]>> } | null = null;
  private passPaths(): Promise<Map<string, string[]>> {
    if (this.pathsRead && cacheAge(this.now(), this.pathsRead.at) < PATHS_PASS_MS) return this.pathsRead.value;
    const value = this.paths(); this.pathsRead = { at: this.now(), value };
    void value.catch(() => { if (this.pathsRead?.value === value) this.pathsRead = null; });
    return value;
  }
  /**
   * The developer's GitHub logins (every gh account), for the default's "No review in your own repos". Set by the
   * server; a local `gh auth status` read gh's own client caches for an hour.
   */
  logins: () => Promise<string[]> = async () => [];
  private loginsRead: Promise<void> | null = null;
  /**
   * Reads the logins into the review rules. Never waits on gh past `waitMs` (a hanging gh leaves the last logins, and
   * an RPC never waits on it: rpc-ack); one read at a time. A changed login set counts as a save (scopes, Needs you).
   */
  refreshLogins(waitMs = 0): Promise<void> {
    this.loginsRead ??= this.logins().then(list => {
      const before = reviewRules().logins.join();
      setReviewRules({ logins: list });
      // Only the rule tells your own repositories from the rest, so only a rule that differs between them cares.
      if (reviewRules().logins.join() !== before && this.current().rule.own !== this.current().rule.other) this.onChanged();
    }, () => undefined).finally(() => { this.loginsRead = null; });
    return Promise.race([this.loginsRead, new Promise<void>(resolve => setTimeout(resolve, waitMs).unref?.())]);
  }
  /** Called after every save, so derived files (scopes.json) can be rewritten. */
  onChanged: () => void = () => undefined;
  /** pr-workflow.json, written behind the reply (an-ack-never-waits-on-the-disk, server/write-behind.ts). */
  readonly persist: WriteBehind<PrWorkflowConfig>;
  constructor(readonly directory: string, private probe: Probe = fsProbe(), private now = Date.now, private ttl = 600_000) {
    this.persist = new WriteBehind({ path: this.path, encode: config => JSON.stringify(config, null, 2), forget: () => { this.cached = null; } });
  }
  private get path() { return join(this.directory, "pr-workflow.json"); }
  /** Waits for the mutations in flight, then writes what is pending; the worker's stop calls it. */
  async flush(): Promise<void> { await this.tail; await this.persist.flush(); }

  async read(): Promise<PrWorkflowConfig> {
    if (this.cached) return this.cached;
    let config: PrWorkflowConfig;
    // Version 1 (fields per repository) moves to Workflows here, every repository's settings kept (`fromV1`).
    try { config = parseConfig(JSON.parse(await this.persist.read())); }
    catch (error) {
      // An unreadable file means the defaults (auto everywhere), never an error that stops merging or tracking.
      config = emptyPrWorkflowConfig();
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") config.migratedAt = new Date(this.now()).toISOString();
    }
    this.cached = config; setReviewRules(configReviewRules(config));
    return config;
  }
  /** Synchronous view for hot paths (attention, scopes); defaults until the first read finishes. */
  current(): PrWorkflowConfig { return this.cached ?? emptyPrWorkflowConfig(); }

  mutate(work: (config: PrWorkflowConfig) => void): Promise<PrWorkflowConfig> {
    const next = this.tail.then(async () => {
      const config = structuredClone(await this.read());
      work(config);
      const parsed = prWorkflowConfigSchema.parse(normalise(config));
      this.cached = parsed; setReviewRules(configReviewRules(parsed));
      this.persist.set(parsed);
      this.onChanged();
      return parsed;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  /**
   * One-time seed: an install that already has a /fix-pr skill or command keeps using it for review comments.
   * Everyone else gets the built-in instructions. Runs once, whatever it finds.
   */
  async migrate(found: () => Promise<boolean> = () => hasFixPr()): Promise<PrWorkflowConfig> {
    const config = await this.read();
    if (config.migratedAt) return config;
    const seed = await found();
    return this.mutate(c => {
      if (c.migratedAt) return;
      if (seed) for (const w of c.workflows) if (w.reviewFix.kind === "builtin") w.reviewFix = { kind: "command", command: REVIEW_FIX_SEED };
      c.migratedAt = new Date(this.now()).toISOString();
    });
  }

  private async machineState(fresh: boolean) {
    if (!fresh && this.machine && cacheAge(this.now(), this.machine.at) < this.ttl) return this.machine;
    const [gtInstalled, signedIn] = await Promise.all([this.probe.gtInstalled(), this.probe.signedIn()]);
    this.machine = { at: this.now(), gtInstalled, signedIn };
    return this.machine;
  }
  /** What auto picks for a repository, cached for ten minutes (fresh: Settings' Check again). */
  async detect(repo: string, fresh = false, freshMachine = fresh): Promise<Detected> {
    const key = repoKey(repo);
    const hit = this.detected.get(key);
    if (!fresh && hit && cacheAge(this.now(), hit.at) < this.ttl) return hit;
    const machine = await this.machineState(freshMachine);
    const candidates = [...new Set((await this.passPaths()).get(key) ?? [])];
    let path = candidates[0] ?? null;
    const detection: Detection = { gtInstalled: machine.gtInstalled, signedIn: machine.signedIn, path, initialised: false };
    // File reads only, stopping at the first checkout set up for Graphite.
    if (machine.gtInstalled && machine.signedIn) for (const candidate of candidates) {
      if (await this.probe.initialised(candidate).catch(() => false)) { detection.initialised = true; path = candidate; break; }
    }
    const value = { at: this.now(), path, ...detect(detection) };
    this.detected.set(key, value);
    return value;
  }
  /** Auto's answer before a repository is known: Graphite only where the CLI is installed and signed in. */
  private guess(): PrWorkflow { return this.machine?.gtInstalled && this.machine.signedIn ? "graphite" : "github"; }
  /** The cached resolution, without touching the disk: hot paths use this. */
  cachedWorkflow(repo: string | null): PrWorkflow {
    const setting = workflowFor(this.current(), repo).workflow.ship;
    if (setting !== "auto") return setting;
    return (repo && this.detected.get(repoKey(repo))?.workflow) || this.guess();
  }
  async workflow(repo: string): Promise<PrWorkflow> {
    const config = await this.read();
    const { setting } = repoSetting(config, repo);
    return resolveWorkflow(setting, setting === "auto" ? (await this.detect(repo)).workflow : "github");
  }
  /** Resolve every repository up front so `cachedWorkflow` is right for the observe loop. Cheap: fs checks only. */
  async warm(repos: Iterable<string>): Promise<void> {
    await this.read();
    await this.machineState(false);
    for (const repo of new Set([...repos].map(repoKey))) await this.detect(repo).catch(() => undefined);
  }
  /** The mode an agent is told for `repo`: "gitlab" for a GitLab project, else the repository's workflow. */
  agentMode(repo: string | null): AgentMode { return repo && forgeOf(repo) === "gitlab" ? "gitlab" : this.cachedWorkflow(repo); }
  /**
   * The workspace's agent text rules. `repo`: the workspace's main repository, `repos`: every repository it touches (its
   * open PRs and its checkout). Each repository keeps its own rule (#796, invariant 818): a rule that differs across them
   * is named per repository (`noReviewRepos`, `elsewhere`), never decided by one of them, so registering a PR in one
   * repository never rewrites another's. One rule across them all: the same object as before, byte for byte.
   */
  agentWorkflow(repo: string | null, repos: Iterable<string> = repo ? [repo] : []): AgentWorkflow {
    const all = [...new Set([...repos].map(repoKey))].sort();
    const comments = workspaceReviewComments((all.length ? all : [repo]).map(r => reviewCommentsFor(this.current(), r)));
    const fixOf = (r: string | null) => commandName(reviewFixFor(this.current(), r));
    // "reply" is today's text, so it isn't written: scopes.json and the hook stay byte-for-byte what they were.
    const workflow: AgentWorkflow = { mode: this.agentMode(repo), reviewFix: fixOf(repo), ...(comments !== "reply" ? { reviewComments: comments } : {}), ...(comments === "reply" && repo && this.gitlabReplies(repo) ? { gitlabReplies: true as const } : {}) };
    const main = repo ? repoKey(repo) : null;
    const elsewhere = all.filter(r => r !== main).map(r => ({ repo: r, mode: this.agentMode(r), reviewFix: fixOf(r) })).filter(e => e.mode !== workflow.mode || e.reviewFix !== workflow.reviewFix);
    if (elsewhere.length) workflow.elsewhere = elsewhere;
    const none = all.filter(r => repoReview(r) === "none");
    if (none.length && none.length === all.length) workflow.noReview = true;
    else if (none.length) workflow.noReviewRepos = none;
    return workflow;
  }
  reviewFix(repo: string | null): ReviewFix { return reviewFixFor(this.current(), repo); }
  /** Whether agents answer the discussions of this GitLab project themselves, with glab. */
  gitlabReplies(repo: string): boolean { return this.agentMode(repo) === "gitlab" && stepAllowed(workflowFor(this.current(), repo).workflow, "reply"); }
  reviewComments(repo: string | null): ReviewComments { return reviewCommentsFor(this.current(), repo); }

  /** The developer's merge queue setting for a repository (invariant 829); null: detect. */
  queueSetting(repo: string): MergeQueueSetting | null { return this.current().repos[repoKey(repo)]?.mergeQueue ?? null; }
  async view(repos: Iterable<string>, fresh = false, github: (repo: string) => RepoWorkflowView["github"] = () => null, canMerge: (repo: string) => boolean | null = () => null, queue: (repo: string) => RepoQueue | null = () => null, likely: (repo: string) => string[] = () => [], others: (repo: string) => QueueOthers | null = () => null): Promise<PrWorkflowView> {
    const config = await this.read();
    void this.refreshLogins();
    const machine = await this.machineState(fresh);
    const rows: RepoWorkflowView[] = [];
    for (const repo of [...new Set([...repos].map(repoKey))].sort()) {
      const d = await this.detect(repo, fresh, false);
      const { workflow, from } = workflowFor(config, repo);
      const effective = resolveWorkflow(workflow.ship, d.workflow);
      rows.push({
        repo, workflow: workflow.id, workflowFrom: from, setting: workflow.ship, inherits: from !== "repo", detected: d.workflow, effective,
        reason: d.reason, path: d.path, mergeMethod: workflow.mergeMethod, reviewFix: workflow.reviewFix, reviewComments: workflow.reviewComments, review: workflow.review,
        deploy: config.repos[repo]?.deploy ?? null, github: github(repo), canMerge: canMerge(repo),
        queueSetting: config.repos[repo]?.mergeQueue ?? null, queue: settingsQueue(config.repos[repo]?.mergeQueue ?? null, queue(repo), !!github(repo)?.mergeQueue, effective === "graphite"),
        ...(likely(repo).length ? { queueLabels: likely(repo) } : {}), ...(others(repo) ? { queueOthers: others(repo)! } : {}),
      });
    }
    // A workflow's count: the known repositories on it, picked or by the rule.
    // `steps` is always there, empty when nothing is set: that is how the app knows this version keeps them.
    const workflows = config.workflows.map(w => ({ ...w, steps: w.steps ?? {}, ...(w.answered ? { answered: w.answered.filter(r => config.repos[r]?.workflow === w.id) } : {}), repos: rows.filter(r => r.workflow === w.id).length }));
    const other = workflowById(config, config.rule.other);
    return { gt: { installed: machine.gtInstalled, signedIn: machine.signedIn }, workflows, rule: { ...config.rule }, logins: [...reviewRules().logins], default: other.ship, reviewFix: other.reviewFix, reviewComments: other.reviewComments, repos: rows };
  }
}

/**
 * The Merge queue a Settings row shows (invariant 829), from the same rule the reads use (`resolveQueue`). `found` is
 * the queue a PR read resolved: one an override since cleared resolved isn't detection, and a Graphite label counts
 * only where the repository ships through Graphite. GitHub's own queue, which a "No queue" setting can't turn off,
 * comes from GitHub's merge settings or a read that found it.
 */
export function settingsQueue(setting: MergeQueueSetting | null, found: RepoQueue | null, githubSays: boolean, graphite: boolean): RepoQueue | null {
  const detected = found && found.from !== "setting" ? found : null;
  const githubQueue = githubSays || detected?.kind === "github";
  if (setting) return resolveQueue({ setting, githubQueue, graphite: false, found: detected });
  if (githubQueue) return resolveQueue({ githubQueue, graphite: false });
  if (detected?.kind === "graphite" && !graphite) return NO_QUEUE;
  return detected;
}
