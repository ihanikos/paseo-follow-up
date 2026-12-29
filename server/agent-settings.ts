import { LOAD } from "../shared/coordination";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WriteBehind } from "./write-behind";
import {
  AGENT_ROLES, EMPTY_AGENT_SETTINGS, hasSame, isJobRole, parseAgentSettings, resolveRole, turnDispositionSettings, taskUpdateSettings, parkedWakeSettings, outdatedAskSettings, type TaskUpdateSettingsFile, type ParkedWakeSettingsFile, type OutdatedAskSettingsFile,
  type AgentRole, type AgentSettingsFile, type Catalog, type CatalogProvider, type RoleConfig, type SavedRole, type TurnDispositionSettingsFile,
} from "../shared/agent-settings";
import { landedSettings, mergeLandedSettings, type LandedSettings, type LandedSettingsFile } from "../shared/landed-closes";
import { runnableRole } from "../shared/job-rows";
import { providerCleared, roleAfter } from "./saved-parts";

/**
 * The role settings file (`agents.json`), its own small file next to state.json. Read once and cached; changes are
 * serialized and validated, then saved behind the reply (an-ack-never-waits-on-the-disk, server/write-behind.ts),
 * atomic and owner-only, and only when the developer changes something.
 */
export class AgentSettingsStore {
  private tail: Promise<unknown> = Promise.resolve();
  private cached: { file: AgentSettingsFile; invalid: AgentRole[] } | null = null;
  /** agents.json, written behind the reply. */
  readonly persist: WriteBehind<AgentSettingsFile>;
  /** `delayMs`: WriteBehind's window (0: right after the reply). A test that asserts a save is still pending passes a
   * long one, so only flush() or the worker's stop writes it (a 0 ms timer would race the test's next await). */
  constructor(readonly directory: string, { delayMs = 0 }: { delayMs?: number } = {}) { this.persist = new WriteBehind({ path: this.path, encode: file => JSON.stringify(file, null, 2), delayMs }); }
  private get path() { return join(this.directory, "agents.json"); }
  /** Waits for the changes in flight, then writes what is pending; the worker's stop calls it. */
  async flush(): Promise<void> { await this.tail; await this.persist.flush(); }

  async load(): Promise<{ file: AgentSettingsFile; invalid: AgentRole[] }> {
    if (this.cached) return this.cached;
    let raw: unknown = null;
    try { raw = JSON.parse(await readFile(this.path, "utf8")); } catch { /* missing or unreadable: defaults */ }
    this.cached = raw === null ? { file: structuredClone(EMPTY_AGENT_SETTINGS), invalid: [] } : parseAgentSettings(raw);
    return this.cached;
  }
  /**
   * Paseo's provider catalog, for roles left on their default (shared/job-rows.ts runnableRole). Set once the worker has
   * one; null keeps the declared defaults.
   */
  catalog: (() => Promise<Catalog | null>) | null = null;
  private async runnable(file: AgentSettingsFile, roles: AgentRole[]): Promise<RoleConfig[]> {
    const resolved = roles.map(r => resolveRole(file, r));
    const needs = resolved.some(r => file.roles[r.role]?.provider === undefined);
    const catalog = needs && this.catalog ? await this.catalog().catch(() => null) : null;
    return resolved.map(r => runnableRole(r, file.roles[r.role], catalog));
  }
  /** The role as it would run on its own pick, also while it is set to run as the main agent does. */
  private async alone(file: AgentSettingsFile, role: AgentRole): Promise<RoleConfig> {
    return (await this.runnable({ ...file, roles: { ...file.roles, [role]: { ...file.roles[role], same: false } } }, [role]))[0]!;
  }
  /** The role as it runs: the saved pick, or the default on a provider Paseo has. */
  async role(role: AgentRole): Promise<RoleConfig> { return (await this.runnable((await this.load()).file, [role]))[0]!; }
  async all(): Promise<Record<AgentRole, RoleConfig>> {
    const list = await this.runnable((await this.load()).file, [...AGENT_ROLES]);
    return Object.fromEntries(list.map(r => [r.role, r])) as Record<AgentRole, RoleConfig>;
  }

  /** Replace one role's saved entry, or with `parts` only the fields it names; null resets it to the default. */
  save(role: AgentRole, entry: SavedRole | null, parts = false): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file } = await this.load();
      const copy: AgentSettingsFile = structuredClone(file);
      if (entry === null) delete copy.roles[role];
      else {
        const parsed = parseAgentSettings({ roles: { [role]: parts ? roleAfter(file, role, entry, await this.alone(providerCleared(file, role, entry), role)) : entry } });
        if (parsed.invalid.length) throw new Error(`That ${role} setting isn't valid.`);
        copy.roles[role] = clean(role, parsed.file.roles[role] ?? {});
        if (!Object.keys(copy.roles[role]!).length) delete copy.roles[role];
      }
      this.cached = { file: copy, invalid: (this.cached?.invalid ?? []).filter(r => r !== role) };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** Show Progress runs (outside runs, docs/outside-runs.md): on unless the developer turned it off. */
  async outsideRunsEnabled(): Promise<boolean> { return (await this.load()).file.enable_outside_runs !== false; }
  setOutsideRuns(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_outside_runs: enabled };
      // On is the default: absent, like enable_wait.
      if (enabled) delete copy.enable_outside_runs;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** The load threshold (docs/coordination.md section 3): messages from agents an hour. */
  async agentMessagesPerHour(): Promise<number> { return (await this.load()).file.agent_messages_per_hour ?? LOAD.agentMessagesPerHour; }
  /** null goes back to the default (the key leaves the file). */
  setAgentMessagesPerHour(value: number | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      if (value === null || value === LOAD.agentMessagesPerHour) delete copy.agent_messages_per_hour; else copy.agent_messages_per_hour = value;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Keep tasks moving (shared/features.mjs `tasks`), over the task switches below: on unless the developer turned it off. */
  setKeepTasks(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_keep_tasks: enabled };
      if (enabled) delete copy.enable_keep_tasks;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Coordination tips (docs/coordination.md): on unless the developer turned it off. */
  setCoordinationTips(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_coordination_tips: enabled };
      // On is the default: absent, like enable_wait.
      if (enabled) delete copy.enable_coordination_tips;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Hand-offs link their task (shared/task-links.ts): on unless the developer turned it off. */
  setTaskLinks(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_task_links: enabled };
      if (enabled) delete copy.enable_task_links;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** What moves a task (shared/task-movers.ts): on unless the developer turned it off. */
  setTaskMovers(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_task_movers: enabled };
      if (enabled) delete copy.enable_task_movers;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** One list of tasks nothing moves (shared/task-nudges.ts): on unless the developer turned it off. */
  setTaskNudges(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_task_nudges: enabled };
      if (enabled) delete copy.enable_task_nudges;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Landed work closes itself (shared/landed-closes.ts): on unless the developer turned it off. */
  setLandedCloses(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_landed_closes: enabled };
      if (enabled) delete copy.enable_landed_closes;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** A request with no task gets one turn-end line (every-developer-turn-has-a-disposition): on unless turned off. */
  setTurnDispositions(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_turn_dispositions: enabled };
      if (enabled) delete copy.enable_turn_dispositions;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Parked work names its wake (parked-names-its-wake): on unless turned off. */
  setParkedWakes(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_parked_wakes: enabled };
      if (enabled) delete copy.enable_parked_wakes;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Task updates heard together (shared/task-updates.ts): on unless turned off. */
  setTaskUpdates(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_task_updates: enabled };
      if (enabled) delete copy.enable_task_updates;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Its dry run in use (on unless saved off). */
  async taskUpdateSettings(): Promise<{ dryRun: boolean }> { return taskUpdateSettings((await this.load()).file.task_updates); }
  /** A change saved; dry_run back to its default (or null) leaves the file. */
  setTaskUpdateSettings(change: TaskUpdateSettingsFile | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      const dry = change === null ? undefined : change.dry_run ?? copy.task_updates?.dry_run;
      if (dry === false) copy.task_updates = { dry_run: false }; else delete copy.task_updates;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Waking waiting tasks' agents (shared/wait-wakes.ts): its dry run in use (on unless saved off). */
  async parkedWakeSettings(): Promise<{ dryRun: boolean }> { return parkedWakeSettings((await this.load()).file.parked_wakes); }
  /** A change saved; dry_run back to its default (or null) leaves the file. */
  setParkedWakeSettings(change: ParkedWakeSettingsFile | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      const dry = change === null ? undefined : change.dry_run ?? copy.parked_wakes?.dry_run;
      if (dry === false) copy.parked_wakes = { dry_run: false }; else delete copy.parked_wakes;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Outdated asks: its dry run in use (off unless saved on). Read on every pass, so a change needs no restart. */
  async outdatedAskSettings(): Promise<{ dryRun: boolean }> { return outdatedAskSettings((await this.load()).file.outdated_asks); }
  /** A change saved; dry_run back to its default (or null) leaves the file. */
  setOutdatedAskSettings(change: OutdatedAskSettingsFile | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      const dry = change === null ? undefined : change.dry_run ?? copy.outdated_asks?.dry_run;
      if (dry === true) copy.outdated_asks = { dry_run: true }; else delete copy.outdated_asks;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** A request with no task: its dry run in use (on unless saved off). */
  async turnDispositionSettings(): Promise<{ dryRun: boolean }> { return turnDispositionSettings((await this.load()).file.turn_dispositions); }
  /** A change saved; dry_run back to its default (or null) leaves the file. */
  setTurnDispositionSettings(change: TurnDispositionSettingsFile | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      const dry = change === null ? undefined : change.dry_run ?? copy.turn_dispositions?.dry_run;
      if (dry === false) copy.turn_dispositions = { dry_run: false }; else delete copy.turn_dispositions;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Its dry run, settle time and release sources in use (defaults for what the file lacks). */
  async landedCloseSettings(): Promise<LandedSettings> { return landedSettings((await this.load()).file.landed_closes); }
  /** A change merged onto the saved one; null goes back to every default (the key leaves the file). */
  setLandedCloseSettings(change: LandedSettingsFile | null): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file) };
      const merged = change === null ? undefined : mergeLandedSettings(copy.landed_closes, change);
      if (merged) copy.landed_closes = merged; else delete copy.landed_closes;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
  /** Wait for background jobs: on unless the developer turned it off. */
  async waitEnabled(): Promise<boolean> { return (await this.load()).file.enable_wait !== false; }
  setWait(enabled: boolean): Promise<AgentSettingsFile> {
    const next = this.tail.then(async () => {
      const { file, invalid } = await this.load();
      const copy: AgentSettingsFile = { ...structuredClone(file), enable_wait: enabled };
      if (enabled) delete copy.enable_wait;
      this.cached = { file: copy, invalid };
      this.persist.set(copy);
      return copy;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

}

/** Fields a role doesn't use aren't stored. */
function clean(role: AgentRole, entry: SavedRole): SavedRole {
  const out: SavedRole = { ...entry };
  if (isJobRole(role)) { delete out.mode; delete out.same; } else { delete out.dailyCap; delete out.maxPromptChars; }
  if (role !== "ranker") delete out.cadenceMinutes;
  if (role !== "about") { delete out.renameWords; delete out.renameChars; }
  if (!hasSame(role)) delete out.same;
  return out;
}

type SnapshotEntry = { provider: string; status?: string; enabled?: boolean; error?: string; label?: string;
  models?: { id: string; label?: string; description?: string; isDefault?: boolean; isSelectable?: boolean; thinkingOptions?: { id: string; label?: string; isDefault?: boolean }[] }[];
  modes?: { id: string; label?: string; permissionTier?: string; colorTier?: string; isUnattended?: boolean }[]; defaultModeId?: string | null };
export type CatalogSource = () => Promise<{ entries?: SnapshotEntry[] } | null>;

/** Turns Paseo's provider snapshot into the picker's catalog. Unavailable providers stay listed with the reason. */
export function catalogFrom(entries: SnapshotEntry[]): CatalogProvider[] {
  return entries.filter(e => e && typeof e.provider === "string").map(e => {
    const ready = e.status === "ready" || e.status === "available";
    const reason = e.enabled === false ? TURNED_OFF : ready ? null : e.status === "loading" ? "Still loading" : e.error ? e.error.slice(0, 120) : "Not installed";
    return {
      id: e.provider, label: e.label || e.provider, available: !reason, reason,
      models: (e.models ?? []).filter(m => m.isSelectable !== false && !/\[1m\]/.test(m.id)).map(m => ({ id: m.id, label: m.label || m.id, isDefault: !!m.isDefault, ...(m.description ? { description: m.description.slice(0, 200) } : {}),
        thinking: (m.thinkingOptions ?? []).map(t => ({ id: t.id, label: t.label || t.id, isDefault: !!t.isDefault })) })),
      modes: (e.modes ?? []).map(m => { const tier = m.permissionTier ?? m.colorTier; return { id: m.id, label: m.label || m.id, ...(tier ? { tier } : {}), ...(m.isUnattended ? { unattended: true } : {}) }; }), defaultMode: e.defaultModeId ?? null,
    };
  });
}

/** Paseo's reason for a provider the developer turned off in its provider settings. */
export const TURNED_OFF = "Turned off in Paseo";

/**
 * The providers that are on in Paseo's provider settings, from the catalog (Paseo's provider snapshot, read through the
 * SDK, never its config file): the harnesses whose MCP servers the source reader asks. Null while there's no catalog.
 */
export function enabledHarnesses(catalog: Catalog | null): ReadonlySet<string> | null {
  if (!catalog || catalog.error || !catalog.providers.length) return null;
  return new Set(catalog.providers.filter(p => p.reason !== TURNED_OFF).map(p => p.id));
}

/** For a role: which providers it can use. Every role can use every provider Paseo has (jobs too, since 1.4.0). */
export function providersFor(_role: AgentRole, catalog: CatalogProvider[]): CatalogProvider[] {
  return catalog;
}

/**
 * The live provider catalog, fetched only when Settings asks (never polled), cached for ten minutes. A failure is
 * returned as an error with an empty list and retried after a minute; it never throws to the screen.
 */
export class ProviderCatalog {
  private cache: { until: number; value: Promise<Catalog> } | null = null;
  private last: Catalog | null = null;
  /** The last catalog read, if any, without reading: for labels on cheap status polls. */
  peek(): Catalog | null { return this.last; }
  constructor(private source: CatalogSource, private now = Date.now) {}
  read(fresh = false): Promise<Catalog> {
    if (!fresh && this.cache && this.cache.until > this.now()) return this.cache.value;
    const value = this.load();
    const entry = { until: this.now() + 600_000, value };
    this.cache = entry;
    // A failure, or providers still loading, isn't kept for ten minutes.
    void value.then(c => { if (!c.error) this.last = c; if (this.cache !== entry) return; if (c.error) entry.until = this.now() + 60_000; else if (c.providers.some(p => p.reason === "Still loading")) entry.until = this.now() + 10_000; });
    return value;
  }
  private async load(): Promise<Catalog> {
    try {
      const snapshot = await this.source();
      const providers = catalogFrom(snapshot?.entries ?? []);
      return { providers, error: providers.length ? null : "Paseo returned no providers.", fetchedAt: new Date(this.now()).toISOString() };
    } catch (error) {
      return { providers: [], error: `Couldn't read Paseo's providers: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}`, fetchedAt: null };
    }
  }
}

export { AGENT_ROLES };
