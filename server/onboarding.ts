import { writeFileAtomic } from "./atomic-write";
import { untilLock, type BeforeLock } from "./write-behind";
import { sweptNativeCount } from "./session-tools";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { applyOnboarding, repairReopened, classifyGhError, holdsAutoSends, classifyInstall, ghCheck, glabCheck, initialOnboarding, offerVisible, onboardingFileSchema, onboardingView, providerChecks, toolsCheck,
  type Check, type Checks, type GhResult, type GlabResult, type OnboardingAction, type OnboardingFile, type OnboardingStep, type OnboardingView, type ProviderInfo, type ProviderUse, type ToolsInput } from "../shared/onboarding";
import { cacheAge } from "../shared/cache-age";
import { GithubAuthError } from "./github-api";

/**
 * Getting started's progress, in `onboarding.json` beside state.json. Created the first time the worker starts with
 * this version: a host with any Follow-up data already on disk is an existing install and is never shown the flow
 * unless the developer asks (Settings → General → Set up Follow-up again). Resumes from the saved step after a reload.
 */
export class OnboardingStore {
  private tail: Promise<unknown> = Promise.resolve();
  private cached: OnboardingFile | null = null;
  private lock: BeforeLock;
  constructor(readonly directory: string, private now = () => new Date()) { this.lock = untilLock(directory, () => { this.cached = null; this.initing = null; }); }
  private get path() { return join(this.directory, "onboarding.json"); }

  private initing: Promise<OnboardingFile> | null = null;
  /**
   * Call once at worker start, before anything writes state.json: decides fresh or existing from what is on disk.
   * Returns the file (created or as saved). Callers that ask at once share one decision (one-init-for-concurrent-
   * callers): the worker's start asks from several places, and separate inits wrote one temp file, so all but one
   * rejected (a fresh install's Sources default then read the kind as unknown), and a late one could read the data
   * the worker had just written as an existing install. A failed first look is tried again by the next caller.
   */
  async init(present?: string[]): Promise<OnboardingFile> {
    if (!this.initing) {
      const first = this.firstLook(present);
      this.initing = first;
      first.catch(() => { if (this.initing === first) this.initing = null; });
    }
    const decided = await this.initing;
    return (await this.load()) ?? decided;
  }
  private async firstLook(present?: string[]): Promise<OnboardingFile> {
    const saved = await this.load();
    if (saved) {
      // setup-never-shows-twice: a settled setup put back to its welcome page before reopens were recorded goes back
      // to done, once per host.
      const repaired = repairReopened(saved);
      if (!repaired) return saved;
      if (repaired.status !== saved.status) console.warn(`[follow-up] setup: repaired a finished setup that had reopened on its own (${saved.status} -> ${repaired.status})`);
      await this.write(repaired).catch(() => { this.cached = repaired; });
      return repaired;
    }
    const listed = present ?? await this.lock.reading(readdir(this.directory)).catch(e => (e as NodeJS.ErrnoException).code === "ENOENT" ? [] as string[] : null);
    // A folder that can't be read, or one where a version was recorded, doesn't say this is a first start.
    const file = initialOnboarding(classifyInstall(listed ?? []), this.now(), !!listed && !listed.includes("versions.json"));
    if (!this.lock.waiting) await this.write(file); // before the lock it is only an answer: start-up decides it again
    return file;
  }
  private async load(): Promise<OnboardingFile | null> {
    if (this.cached) return this.cached;
    try { this.cached = onboardingFileSchema.parse(JSON.parse(await this.lock.reading(readFile(this.path, "utf8")))); return this.cached; }
    // Missing: not initialised yet. Unreadable: treat as an existing install that finished, never force the flow.
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; this.cached = { ...initialOnboarding("existing", this.now()), status: "done", offerDismissed: true }; return this.cached; }
  }
  private async write(file: OnboardingFile) {
    this.lock.check();
    await writeFileAtomic(this.path, JSON.stringify(file, null, 2));
    this.cached = file;
  }
  private mutate(work: (file: OnboardingFile) => OnboardingFile): Promise<OnboardingFile> {
    const next = this.tail.then(async () => { const file = work((await this.load()) ?? await this.init()); await this.write(file); return file; });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Whether the one-time Sources default is still to be written (`sourcesDefault`). */
  async sourcesDue(): Promise<boolean> { return (await this.init()).sourcesDefault === "due"; }
  /** It was written, or the switch was set: never again. */
  async sourcesSettled(): Promise<void> { if (await this.sourcesDue()) await this.mutate(f => ({ ...f, sourcesDefault: "done" })); }
  /** When this install began, if it was new then and that was before `sourcesDefault` was kept; null otherwise or when it can't be told. */
  async beganBeforeSourcesDefault(): Promise<string | null> { const f = await this.init(); return f.install === "fresh" && f.sourcesDefault === null ? f.createdAt : null; }
  /** Whether the engine holds auto-sends (fresh install mid-setup). Synchronous: reads what init or the last write cached. */
  holdsAutoSends(): boolean { return holdsAutoSends(this.cached); }
  /** The client's view. The first time the existing-install offer is shown, its day starts. */
  async view(): Promise<OnboardingView> {
    let file = (await this.load()) ?? await this.init();
    if (offerVisible(file, this.now().getTime()) && !file.offeredAt && !this.lock.waiting) file = await this.mutate(f => ({ ...f, offeredAt: this.now().toISOString() }));
    return onboardingView(file, this.now().getTime());
  }
  async act(action: OnboardingAction, step: OnboardingStep | null = null): Promise<OnboardingView> {
    const file = await this.mutate(f => {
      const next = applyOnboarding(f, action, step, this.now());
      // Every status change is logged with the action that made it, so a setup that reopens can always be traced.
      if (next.status !== f.status) console.warn(`[follow-up] setup: ${action} moved setup ${f.status} -> ${next.status}`);
      return next;
    });
    return onboardingView(file, this.now().getTime());
  }
}

export type CheckDeps = {
  /** `gh api user --jq .login` on the daemon host. */
  /** GitHub on the host: the signed-in login, or why it is off (optional; never a failure). */
  gh: () => Promise<GhResult>;
  /** Whether gh, run from here, can reach the computer's keyring; absent means it can. */
  keyring?: () => boolean;
  /** GitLab on the host (`glab auth status`): signed in, or why not. Optional; absent means no GitLab row. */
  glab?: () => Promise<GlabResult>;
  catalog: () => Promise<{ providers: ProviderInfo[]; error: string | null } | null>;
  /** Which helper roles use which provider right now. */
  use: () => Promise<ProviderUse>;
  tools: () => Promise<ToolsInput>;
  now?: () => number;
};

/** Who gh is signed in as: the first of its accounts that works, and those after it. One GitHub refuses, or gh gives no token for, says nothing about the others, which read pull requests just the same. */
export async function ghLogin(accounts: string[], user: (account: string | null) => Promise<unknown>): Promise<{ login: string }> {
  let why: unknown;
  for (const [i, account] of (accounts.length ? accounts : [null]).entries()) try {
    const said = await user(account) as { login?: unknown } | null;
    return { login: account !== null ? accounts.slice(i).join(", ") : typeof said?.login === "string" ? said.login : "" };
  } catch (error) {
    if (!(error instanceof GithubAuthError)) throw error;
    if (!(why instanceof GithubAuthError && why.noToken)) why = error;
  }
  throw why;
}

/**
 * The readiness checks. Run only when the setup flow asks (no polling), one run at a time, and cached for a minute
 * so moving between steps doesn't re-run gh. `fresh` (Check again) skips the cache.
 */
export class ReadinessChecks {
  private cache: { at: number; value: Promise<Checks> } | null = null;
  constructor(private deps: CheckDeps, private ttlMs = 60_000) {}
  run(fresh = false): Promise<Checks> {
    const now = (this.deps.now ?? Date.now)();
    if (!fresh && this.cache && cacheAge(now, this.cache.at) < this.ttlMs) return this.cache.value;
    const value = this.collect(now);
    this.cache = { at: now, value };
    return value;
  }
  private async collect(now: number): Promise<Checks> {
    const gh = async (): Promise<Check[]> => {
      let result: GhResult;
      try { result = await this.deps.gh(); }
      catch (error) { result = classifyGhError(error); }
      return [ghCheck(result, this.deps.keyring?.())];
    };
    const glab = async (): Promise<Check[]> => this.deps.glab ? [glabCheck(await this.deps.glab().catch(() => ({ error: "missing" as const })))] : [];
    const providers = async (): Promise<Check[]> => providerChecks(await this.deps.catalog().catch(e => ({ providers: [], error: e instanceof Error ? e.message : String(e) })), await this.deps.use().catch(() => ({})));
    const tools = async (): Promise<Check[]> => toolsCheck(await this.deps.tools());
    const groups = await Promise.all([gh(), glab(), providers(), tools()]);
    return { checks: groups.flat(), checkedAt: new Date(now).toISOString() };
  }
}

/**
 * Agents that got Follow-up's tools natively: one `hook-state/native-<agent>.json` per agent (see index.server.ts), plus
 * the ones the worker swept once their agent was gone (server/session-tools.ts sweepSessionFiles), so the count only grows.
 */
export async function nativeAgentCount(directory: string): Promise<number> {
  const hookState = join(directory, "hook-state");
  const files = await readdir(hookState).then(names => names.filter(n => /^native-[\w-]+\.json$/.test(n)).length, () => 0);
  return files + await sweptNativeCount(hookState);
}
