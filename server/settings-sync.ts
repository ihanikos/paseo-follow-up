import { readFile } from "node:fs/promises";
import { untilLock, type BeforeLock } from "./write-behind";
import { join } from "node:path";
import { z } from "zod";
import { lazySchema } from "../shared/lazy-schema";
import {
  SETTINGS_SYNC_CONTRACT, SYNC_DIFFER_MAX, SYNC_HOSTS_MAX, canonical, familyOf, fieldKey, hashValue, parseKey, stampSchema, syncedFields,
  type SettingStore, type Stamp, type SyncView, type SyncWrite,
} from "../shared/settings-sync";
import { keepSidebarShown } from "../shared/view-choices";
import { cacheAge } from "../shared/cache-age";
import { repoKey } from "../shared/reviewers";
import { atomic } from "./overseer";

/**
 * your-settings-are-the-same-on-every-host (invariant 481), the worker's side. Each settings store is one adapter that
 * reads its synced fields as flat keys (`shared/settings-sync.ts` `fieldKey`) and writes them back through the store's
 * own path. The worker stamps a field when its value changes (`observe`: a hash per field in `settings-sync.json`, so
 * every way a setting changes counts, the screen, an agent's tool or an older path, without touching each setter), and
 * takes the app's catch-up writes only when they are newer (`apply`). It never talks to another host.
 */

/** One store as the sync sees it. A value `undefined` (or null) is unset: the store's default. */
export type SyncAdapter = {
  store: SettingStore;
  /** The key families this adapter holds (`display.home_sort`, `agents.roles`). */
  families: readonly string[];
  /**
   * Its fields now. `!<family>` or `!<key>` true marks what can't be read (per-project settings before their project's
   * repository is known). A per-project family also says which entries are stored, as `@<family>` (StoredEntries).
   * `last`: each project's repository as last known, for one Paseo doesn't list or git can't read now.
   */
  read(last?: Readonly<Record<string, string>>): Promise<Record<string, unknown>>;
  /** Writes these keys; null resets one to its default. Returns the keys it could not hold (a project this host lacks). */
  write(values: Record<string, unknown>): Promise<string[] | void>;
};

/** The families whose keys name a repository while their entries are stored by project. */
const BY_REPOSITORY = new Set(["state.projectDefaults", "dispatch.bases"]);
/** A per-project family's stored entries by their own id (a project, or a rule's team): the project, and its repository if known. */
type StoredEntries = Record<string, { project: string; repo: string | null }>;
const choiceSchema = lazySchema(() => z.object({ hostId: z.string(), at: z.number(), by: z.string().max(200) }));
/** What the app last told this copy about the other hosts (for `settings_hosts`). */
export const syncSummarySchema = lazySchema(() => z.object({
  at: z.number(),
  hosts: z.array(z.object({ id: z.string(), label: z.string(), online: z.boolean(), synced: z.boolean(), here: z.boolean() })).max(SYNC_HOSTS_MAX),
  differ: z.array(z.object({ key: z.string(), setting: z.string(), values: z.array(z.object({ host: z.string(), hostId: z.string(), value: z.string() })) })).max(SYNC_DIFFER_MAX),
}));
export type SyncSummary = z.infer<typeof syncSummarySchema>;
const fileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** False until the first observation: fields seen then are stamped `at: 0` (saved before stamps existed). */
  baselined: z.boolean(),
  fields: z.record(z.string(), stampSchema),
  choice: choiceSchema.nullable(),
  summary: syncSummarySchema.nullable(),
  /** Per-project settings as last read: each project's repository, and each family's stored entries (entry id -> project). */
  projects: z.object({ repos: z.record(z.string(), z.string()), stored: z.record(z.string(), z.record(z.string(), z.string())) }).optional(),
}));
type SyncFile = z.infer<typeof fileSchema>;
const EMPTY: SyncFile = { version: 1, baselined: false, fields: {}, choice: null, summary: null };

export class SettingsSync {
  private file: SyncFile = EMPTY;
  private loaded: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** Observations and applies run one after another, so a stamp never races the write it describes. */
  private tail: Promise<unknown> = Promise.resolve();
  /** Called when a field's stamp moved (the feed pushes, the app catches up). */
  onChange: (() => void) | null = null;
  constructor(private d: { directory: string; adapters: readonly SyncAdapter[]; here: () => string | null; tracked: () => Promise<number>; now?: () => number }) { this.lock = untilLock(d.directory, () => { this.loaded = null; return this.load(); }); }
  private lock: BeforeLock;
  /** Values an update saved here by itself, until the next reading: nobody chose them, so they are as old as can be. */
  private kept = new Map<string, string>();
  /** `fields` of a store are being saved as on to keep what this host had (keepInstallDefaults). Call it before the next reading. */
  keptHere(store: "display", fields: readonly string[]): void { for (const f of fields) this.kept.set(fieldKey(store, f), hashValue(true)); }
  private now() { return this.d.now?.() ?? Date.now(); }
  private get path() { return join(this.d.directory, "settings-sync.json"); }
  load(): Promise<void> {
    return this.loaded ??= this.lock.reading((async () => { try { this.file = fileSchema.parse(JSON.parse(await readFile(this.path, "utf8"))); } catch { this.file = EMPTY; } })());
  }
  private save() { this.lock.check(); const value = this.file; this.writing = this.writing.then(() => atomic(this.path, value)).catch(error => console.warn(`[follow-up] settings-sync.json: ${String((error as Error)?.message ?? error)}`)); }
  /** Before the lock nothing was written, and what is asked still waits for it: a stop doesn't. */
  flush(): Promise<void> { return this.lock.waiting ? this.writing : this.tail.then(() => this.writing); }
  /**
   * A round begins once the lock is held (nothing-from-before-the-lock-is-kept): one that read the stores before it
   * would stamp the previous worker's last change, or undo its stamp, as a change made here now, and win on every host.
   */
  private serial<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(() => this.lock.held()).then(work); this.tail = next.catch(() => undefined); return next; }

  families(): string[] { return [...new Set(this.d.adapters.flatMap(a => a.families))]; }
  private async readAll(): Promise<Record<string, unknown>> {
    const parts = await Promise.all(this.d.adapters.map(a => a.read(this.file.projects?.repos ?? {}).catch(error => { console.warn(`[follow-up] settings sync: ${a.store} unreadable (${String((error as Error)?.message ?? error)})`); return null; })));
    // An unreadable store is left out (unknown is not off, invariant 7): its fields neither stamp nor sync this round.
    const out: Record<string, unknown> = {};
    parts.forEach((p, i) => { if (!p) { for (const f of this.d.adapters[i]!.families) out[`!${f}`] = true; return; } Object.assign(out, p); });
    return out;
  }
  private unreadable(values: Record<string, unknown>, key: string) { return values[`!${familyOf(key)}`] === true || values[`!${key}`] === true; }

  // a-setting-is-cleared-only-when-its-entry-is-gone: a per-project key names a repository, so it also vanishes when its
  // project leaves Paseo's list or its repository can't be read, with the setting still stored here.
  /** Why a per-project key that was stamped has no value now: its entry is gone, stored under another repository, or can't be told. */
  private vanished(entries: StoredEntries, key: string): "cleared" | "moved" | "unknown" {
    const { family, part } = splitKey(key); const was = this.file.projects;
    if (!BY_REPOSITORY.has(family)) return "cleared"; // a team's rule: its key is the entry's own
    const sources = Object.entries(was?.stored[family] ?? {}).filter(([, project]) => was!.repos[project] === part).map(([id]) => id);
    if (sources.some(id => id in entries)) return "moved";
    return !sources.length && Object.values(entries).some(e => e.repo === null) ? "unknown" : "cleared";
  }
  /** Whether a per-project key has a value only because its project's repository became known, not because it was set. */
  private matched(entries: StoredEntries, key: string): boolean {
    const { family, part } = splitKey(key); const was = this.file.projects; const stored = was?.stored[family];
    if (!stored) return true; // the first reading (or the first by a version that keeps this): it was stored before
    return Object.entries(entries).some(([id, e]) => (id === part || e.repo === part) && stored[id] === e.project && was!.repos[e.project] !== e.repo);
  }
  /** What is stored now, for the next reading. `only`: these keys (a write's own), leaving the rest as last seen. */
  private remember(values: Record<string, unknown>, only?: ReadonlySet<string>): SyncFile["projects"] {
    const was = this.file.projects; const stored = { ...was?.stored }; const repos: Record<string, string> = { ...was?.repos };
    let known = false;
    for (const f of this.families()) {
      const entries = values[`@${f}`] as StoredEntries | undefined; if (!entries) continue;
      known = true;
      const mine = Object.entries(entries).filter(([id, e]) => !only || only.has(`${f}:${id}`) || only.has(`${f}:${e.repo}`));
      stored[f] = { ...(only ? stored[f] : {}), ...Object.fromEntries(mine.map(([id, e]) => [id, e.project])) };
      for (const [, e] of mine) if (e.repo) repos[e.project] = e.repo;
    }
    if (!known) return was;
    const kept = new Set(Object.values(stored).flatMap(s => Object.values(s)));
    return { repos: Object.fromEntries(Object.entries(repos).filter(([p]) => kept.has(p))), stored };
  }

  /**
   * Stamps every field whose value changed since it was last seen: now, from this host. The very first observation
   * records what is there with `at: 0` (saved before stamps existed); after it, a key that appears is a change too.
   */
  observe(): Promise<boolean> { return this.serial(async () => (await this.observeNow()).changed); }
  /**
   * `values`: what it read, for a caller that goes on with the same reading (a family may become readable meanwhile).
   * `held`: keys with no value now that may still be stored here: neither a value nor a clear.
   */
  private async observeNow(): Promise<{ changed: boolean; values: Record<string, unknown>; held: Set<string> }> {
    await this.load();
    const values = await this.readAll();
    const first = !this.file.baselined;
    const held = new Set<string>(); const NONE = hashValue(null);
    const fields = { ...this.file.fields };
    let changed = false;
    const keys = new Set([...Object.keys(values).filter(k => !/^[!@]/.test(k)), ...Object.keys(fields)]);
    for (const key of keys) {
      if (this.unreadable(values, key)) continue;
      const value = values[key] ?? null;
      const h = hashValue(value);
      const was = fields[key], kept = this.kept.get(key) === h; this.kept.delete(key);
      if (was?.h === h) continue;
      if (!was && value === null) continue;
      const entries = values[`@${familyOf(key)}`] as StoredEntries | undefined;
      const why = value === null && entries ? this.vanished(entries, key) : "cleared";
      if (why === "unknown") { held.add(key); continue; }
      changed = true;
      if (why === "moved") { delete fields[key]; continue; }
      // Set before, and only readable now: as old as what is there. One this host once took for cleared goes just after
      // that clear, so it comes back and still loses to anything set since.
      if (value !== null && entries && (!was || was.h === NONE) && this.matched(entries, key)) fields[key] = was ? { h, at: was.at + 1, host: this.d.here() } : { h, at: 0, host: null };
      else fields[key] = first || kept ? { h, at: 0, host: null } : { h, at: this.now(), host: this.d.here() };
    }
    const projects = this.remember(values);
    if (changed || first || canonical(projects) !== canonical(this.file.projects)) { this.file = { ...this.file, baselined: true, fields, projects }; this.save(); }
    if (changed && !first) this.onChange?.();
    return { changed, values, held };
  }

  /** What the app reads (`follow.settings-sync`, `follow.settings-feed`): every synced field with its stamp. */
  view(): Promise<SyncView> {
    return this.serial(async () => {
      const { values, held } = await this.observeNow();
      const fields: SyncView["fields"] = {};
      for (const [key, stamp] of Object.entries(this.file.fields)) {
        if (this.unreadable(values, key) || held.has(key)) continue;
        const value = values[key] ?? null;
        fields[key] = { value, at: stamp.at, host: stamp.host, ...(value === null ? { unset: true } : {}) };
      }
      // A family that can't be read now isn't offered: the app neither reads its absence as "unset" nor writes it here.
      return { contract: SETTINGS_SYNC_CONTRACT, fields, families: this.families().filter(f => values[`!${f}`] !== true), tracked: await this.d.tracked().catch(() => 0), choice: this.file.choice };
    });
  }

  /**
   * The app's catch-up: each write lands only when its stamp is newer than this field's (or equal and unstamped, the
   * silent take of a host still on the default). The field keeps the stamp it came with, so the newest change stays
   * the newest everywhere and nothing ping-pongs. Returns the keys written.
   */
  apply(writes: Record<string, SyncWrite>): Promise<string[]> {
    return this.serial(async () => {
      const { values: before } = await this.observeNow();
      const families = new Set(this.families().filter(f => before[`!${f}`] !== true));
      const due: Record<string, SyncWrite> = {}; let repaired = false;
      for (const [key, w] of Object.entries(writes)) {
        if (!parseKey(key) || !families.has(familyOf(key))) continue;
        const local: Stamp | undefined = this.file.fields[key];
        if (local && (w.at < local.at || (w.at === local.at && local.h === hashValue(w.value)))) continue;
        // An off that an older Follow-up can't keep stays, and as the newest it goes back to every host (told below). A
        // host's settings the developer picked for every host come as they are.
        const kept = key === "display.view_choices" && !w.picked ? keepSidebarShown(before[key], w.value) : null;
        if (kept) repaired = true;
        due[key] = kept ? { value: kept, at: w.at + 1, host: this.d.here() } : w;
      }
      if (!Object.keys(due).length) return [];
      const written: string[] = [];
      for (const a of this.d.adapters) {
        const mine = Object.entries(due).filter(([k]) => a.families.includes(familyOf(k)));
        if (!mine.length) continue;
        const refused = new Set((await a.write(Object.fromEntries(mine.map(([k, w]) => [k, w.value ?? null])))) ?? []);
        for (const [k] of mine) if (!refused.has(k)) written.push(k);
      }
      // Stamp what the stores now hold (a store may normalise a value), with the stamp each write carried.
      const values = await this.readAll();
      const fields = { ...this.file.fields };
      for (const k of written) fields[k] = { h: hashValue(values[k] ?? null), at: due[k]!.at, host: due[k]!.host };
      this.file = { ...this.file, baselined: true, fields, projects: this.remember(values, new Set(written)) };
      this.save();
      // The app sent something else than what is here now, so its feed has to hear it.
      if (repaired) this.onChange?.();
      return written;
    });
  }

  // ---------- the first meeting, for agents ----------

  /** The app's summary of the hosts and what differs, kept for `settings_hosts`. */
  setSummary(summary: SyncSummary | null): void { void this.load().then(() => { if (canonical(this.file.summary) === canonical(summary)) return; this.file = { ...this.file, summary }; this.save(); }).catch(() => undefined); }
  async summary(): Promise<SyncSummary | null> { await this.load(); return this.file.summary; }
  /** An agent's (or the card's) choice: use `hostId`'s settings everywhere, carried out by the app the next time it sees every host. */
  async choose(hostId: string, by: string): Promise<void> { await this.load(); this.file = { ...this.file, choice: { hostId, at: this.now(), by } }; this.save(); this.onChange?.(); }
  async clearChoice(at: number): Promise<void> { await this.load(); if (this.file.choice && this.file.choice.at <= at) { this.file = { ...this.file, choice: null }; this.save(); } }
  async choice(): Promise<SyncFile["choice"]> { await this.load(); return this.file.choice; }
}

// ---------- adapters ----------

/** A key's family and part (`state.projectDefaults:example/app`). */
const splitKey = (key: string) => { const family = familyOf(key); return { family, part: key.slice(family.length + 1) }; };
const isUnset = (value: unknown, fallback: unknown) => value === undefined || value === null || canonical(value) === canonical(fallback);

/**
 * A Paseo host settings document (`display`, `questions`) read and written through the worker's bridge, as
 * `set_display` writes it. A field at its default reads unset, so a host that never changed it takes yours silently.
 */
export function documentAdapter(store: "display" | "questions", doc: { read(): Promise<{ revision: string; values: Record<string, unknown> }>; write(revision: string, values: Record<string, unknown>): Promise<unknown> }, defaults: Record<string, unknown>): SyncAdapter {
  const fields = syncedFields(store);
  return {
    store, families: fields.map(f => fieldKey(store, f)),
    async read() {
      const { values } = await doc.read();
      return Object.fromEntries(fields.map(f => [fieldKey(store, f), isUnset(values[f], defaults[f]) ? undefined : values[f]]));
    },
    async write(values) {
      for (let attempt = 0; ; attempt++) {
        const now = await doc.read();
        const next: Record<string, unknown> = { ...now.values };
        for (const [k, v] of Object.entries(values)) { const f = parseKey(k)!.field; if (v === null || v === undefined) delete next[f]; else next[f] = v; }
        try { await doc.write(now.revision, next); return; } catch (error) { if (attempt >= 2) throw error; }
      }
    },
  };
}

/** Reads a map field as one key per entry (`store.field:<part>`), lower-casing repositories. */
const entries = (store: SettingStore, field: string, map: Record<string, unknown> | undefined, lower = true) =>
  Object.fromEntries(Object.entries(map ?? {}).map(([part, v]) => [fieldKey(store, field, lower ? part.toLowerCase() : part), v]));
/** Splits a write into plain fields and map entries. */
function byField(values: Record<string, unknown>): Map<string, { part: string | null; value: unknown }[]> {
  const out = new Map<string, { part: string | null; value: unknown }[]>();
  for (const [k, v] of Object.entries(values)) { const p = parseKey(k)!; out.set(p.field, [...out.get(p.field) ?? [], { part: p.part, value: v }]); }
  return out;
}

/**
 * Projects on this host by repository (`owner/name`, lower-case) and back, as last read; null while Paseo hasn't said.
 * Never waits for Paseo (`settings-sync-never-waits-on-paseo`), and unknown is never "no projects": that read every
 * per-project setting as unset, stamped it as changed now, and the app cleared it on the other hosts.
 */
export type ProjectRepos = () => { repoOf: Map<string, string>; idsOf: Map<string, string[]> } | null;

/** A map by project as one key per repository, and what is stored under each project. */
function byRepository(family: string, map: Record<string, unknown>, repoOf: (project: string) => string | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}; const entries: StoredEntries = {};
  for (const [project, value] of Object.entries(map)) { const repo = repoOf(project); entries[project] = { project, repo }; if (repo) out[`${family}:${repo}`] ??= value; }
  return { ...out, [`@${family}`]: entries };
}

/** How old the projects may be before they are read again, and how long one reading may take before another starts. */
export const PROJECT_REPOS_MS = 60_000;
/**
 * Paseo's projects by repository as last read, for the adapters: never waits (`settings-sync-never-waits-on-paseo`). An
 * old list is read again in the background, and `changed` runs when a new one differs. A reading that fails leaves the
 * last list, and the next look reads again; so does one that never ends, after PROJECT_REPOS_MS.
 */
export class KnownProjects {
  private known: ReturnType<ProjectRepos> = null; private at = 0; private reading: { since: number } | null = null;
  constructor(private d: { read: () => Promise<readonly { id: string; repo: string | null }[]>; changed: () => void; now?: () => number }) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  readonly get: ProjectRepos = () => {
    const now = this.now();
    if (!(this.reading && now - this.reading.since < PROJECT_REPOS_MS) && cacheAge(now, this.at) > PROJECT_REPOS_MS) void this.look();
    return this.known;
  };
  private async look(): Promise<void> {
    const mine = this.reading = { since: this.now() };
    try {
      const repoOf = new Map<string, string>(), idsOf = new Map<string, string[]>();
      for (const p of await this.d.read()) {
        if (!p.repo) continue;
        const key = repoKey(p.repo);
        repoOf.set(p.id, key); idsOf.set(key, [...idsOf.get(key) ?? [], p.id]);
      }
      if (this.reading !== mine) return; // a later reading took over
      const changed = !this.known || canonical([...this.known.repoOf]) !== canonical([...repoOf]);
      this.known = { repoOf, idsOf }; this.at = this.now();
      if (changed) this.d.changed();
    } catch { /* the last list stands */ } finally { if (this.reading === mine) this.reading = null; }
  }
}

/** Settings → Agents's own fields in `state.json`, and per-project tracking keyed by repository. */
export function followAdapter(store: { snapshot(): Promise<Record<string, any>>; mutate(work: (s: Record<string, any>) => void): Promise<unknown> }, projects: ProjectRepos, after?: () => void | Promise<void>): SyncAdapter {
  const plain = ["enable_follow_every", "enable_auto_sends_default", "activeWindowDays", "maxAutoSends", "archive_review"] as const;
  return {
    store: "state", families: [...plain.map(f => fieldKey("state", f)), fieldKey("state", "projectDefaults")],
    async read(last = {}) {
      const s = await store.snapshot(); const repoOf = projects()?.repoOf;
      const out: Record<string, unknown> = Object.fromEntries(plain.map(f => [fieldKey("state", f), s[f]]));
      if (!repoOf) return { ...out, [`!${fieldKey("state", "projectDefaults")}`]: true };
      return { ...out, ...byRepository(fieldKey("state", "projectDefaults"), (s.projectDefaults ?? {}) as Record<string, boolean>, pid => repoOf.get(pid) ?? last[pid] ?? null) };
    },
    async write(values) {
      const idsOf = projects()?.idsOf; const refused: string[] = [];
      await store.mutate(s => {
        for (const [k, v] of Object.entries(values)) {
          const p = parseKey(k)!;
          if (p.field !== "projectDefaults") { if (v === null) delete s[p.field]; else s[p.field] = v; continue; }
          const ids = idsOf?.get(p.part ?? "") ?? [];
          if (!ids.length) { refused.push(k); continue; }
          const map = { ...(s.projectDefaults ?? {}) } as Record<string, boolean>;
          for (const id of ids) { if (v === null) delete map[id]; else map[id] = v as boolean; }
          s.projectDefaults = map;
        }
      });
      await after?.();
      return refused;
    },
  };
}

/** Settings → Agents (`agents.json`): each role's pick, its feature switches and the load threshold. */
type AgentsFile = { roles: Record<string, unknown>; enable_wait?: boolean; enable_outside_runs?: boolean; enable_keep_tasks?: boolean; enable_coordination_tips?: boolean; enable_task_links?: boolean; enable_task_movers?: boolean; agent_messages_per_hour?: number } & Record<string, unknown>;
type AgentsStore = {
  load(): Promise<{ file: AgentsFile }>; save(role: never, entry: never): Promise<unknown>;
  setWait(on: boolean): Promise<unknown>; setOutsideRuns(on: boolean): Promise<unknown>; setKeepTasks(on: boolean): Promise<unknown>; setCoordinationTips(on: boolean): Promise<unknown>;
  setTaskLinks(on: boolean): Promise<unknown>; setTaskMovers(on: boolean): Promise<unknown>; setAgentMessagesPerHour(value: number | null): Promise<unknown>;
  setParkedWakes(on: boolean): Promise<unknown>; setTurnDispositions(on: boolean): Promise<unknown>; setLandedCloses(on: boolean): Promise<unknown>; setTaskNudges(on: boolean): Promise<unknown>; setTaskUpdates(on: boolean): Promise<unknown>;
  setTurnDispositionSettings(change: never): Promise<unknown>; setLandedCloseSettings(change: never): Promise<unknown>; setTaskUpdateSettings(change: never): Promise<unknown>; setParkedWakeSettings(change: never): Promise<unknown>; setOutdatedAskSettings(change: never): Promise<unknown>;
};
/** Each feature switch in agents.json (absent means on, so only a false is synced) and the store's setter for it. */
const AGENT_SWITCHES = {
  enable_wait: "setWait", enable_outside_runs: "setOutsideRuns", enable_keep_tasks: "setKeepTasks", enable_coordination_tips: "setCoordinationTips",
  enable_task_links: "setTaskLinks", enable_task_movers: "setTaskMovers", enable_parked_wakes: "setParkedWakes", enable_turn_dispositions: "setTurnDispositions", enable_landed_closes: "setLandedCloses", enable_task_nudges: "setTaskNudges", enable_task_updates: "setTaskUpdates",
} as const satisfies Partial<Record<keyof AgentsFile, keyof AgentsStore>>;
/**
 * Each feature's settings object in agents.json (only what differs from its defaults is kept) and the store's setter,
 * which merges a change and clears to the defaults with null. Synced whole: the newest host's object replaces this one's.
 */
const AGENT_OBJECTS = {
  turn_dispositions: "setTurnDispositionSettings",
  landed_closes: "setLandedCloseSettings",
  task_updates: "setTaskUpdateSettings",
  parked_wakes: "setParkedWakeSettings",
  outdated_asks: "setOutdatedAskSettings",
} as const satisfies Record<string, keyof AgentsStore>;
/** `after`: the switches were written past `follow.set-feature`, so the worker's own copies of them are read again. */
export function agentsAdapter(store: AgentsStore, after?: () => Promise<void> | void): SyncAdapter {
  const switches = Object.keys(AGENT_SWITCHES) as (keyof typeof AGENT_SWITCHES)[];
  const objects = Object.keys(AGENT_OBJECTS) as (keyof typeof AGENT_OBJECTS)[];
  return {
    store: "agents", families: [fieldKey("agents", "roles"), ...switches.map(f => fieldKey("agents", f)), fieldKey("agents", "agent_messages_per_hour"), ...objects.map(f => fieldKey("agents", f))],
    async read() {
      const { file } = await store.load();
      return {
        ...entries("agents", "roles", file.roles, false),
        ...Object.fromEntries(switches.map(f => [fieldKey("agents", f), file[f] === false ? false : undefined])),
        [fieldKey("agents", "agent_messages_per_hour")]: file.agent_messages_per_hour,
        // A settings object with nothing saved reads as unset (every default).
        ...Object.fromEntries(objects.map(f => { const v = file[f]; return [fieldKey("agents", f), v && typeof v === "object" && Object.keys(v).length ? v : undefined]; })),
      };
    },
    async write(values) {
      for (const [field, list] of byField(values)) for (const { part, value } of list) {
        if (field === "roles" && part) await store.save(part as never, (value ?? null) as never);
        if (field in AGENT_SWITCHES) await store[AGENT_SWITCHES[field as keyof typeof AGENT_SWITCHES]](value !== false);
        if (field === "agent_messages_per_hour") await store.setAgentMessagesPerHour(typeof value === "number" ? value : null);
        // Replaced whole: clear to the defaults, then save the other host's differences.
        if (field in AGENT_OBJECTS) {
          const set = AGENT_OBJECTS[field as keyof typeof AGENT_OBJECTS];
          await store[set](null as never);
          if (value && typeof value === "object") await store[set](value as never);
        }
      }
      await after?.();
    },
  };
}

/** A JSON store with `read` and `mutate` whose synced fields are plain values or per-repository maps. */
export function mapStoreAdapter<T extends Record<string, any>>(store: SettingStore, o: { read(): Promise<T>; mutate(fn: (file: T) => void): Promise<unknown>; defaults: Partial<Record<string, unknown>>; maps: readonly string[]; after?: () => void }): SyncAdapter {
  const fields = syncedFields(store);
  return {
    store, families: fields.map(f => fieldKey(store, f)),
    async read() {
      const file = await o.read();
      const out: Record<string, unknown> = {};
      for (const f of fields) {
        if (o.maps.includes(f)) Object.assign(out, entries(store, f, file[f]));
        else out[fieldKey(store, f)] = isUnset(file[f], o.defaults[f]) ? undefined : file[f];
      }
      return out;
    },
    async write(values) {
      await o.mutate(file => {
        const f = file as Record<string, any>;
        for (const [field, list] of byField(values)) for (const { part, value } of list) {
          if (part === null) { f[field] = value === null ? structuredClone(o.defaults[field]) : value; continue; }
          // An entry keyed by repository: replace the one whatever its case was saved in.
          const map = { ...(f[field] ?? {}) } as Record<string, unknown>;
          for (const k of Object.keys(map)) if (k.toLowerCase() === part) delete map[k];
          if (value !== null) map[part] = value;
          f[field] = map;
        }
      });
      o.after?.();
    },
  };
}

/**
 * Dispatch's settings in `dispatch.json`: its actions and the no-team rule are yours; team rules (team → project) and
 * bases (project → branch) are per project, keyed by repository. A rule or base for a repository this host has no
 * project for is left out here (it stays on the host that has one).
 */
export function dispatchAdapter(store: { read(): Promise<{ actions: unknown; asIs?: unknown; noTeam: string; rules: Record<string, string>; bases: Record<string, string> }>; mutate(fn: (f: { actions: unknown; asIs?: unknown; noTeam: string; rules: Record<string, string>; bases: Record<string, string> }) => void): Promise<unknown> }, projects: ProjectRepos): SyncAdapter {
  return {
    store: "dispatch", families: ["actions", "asIs", "noTeam", "rules", "bases"].map(f => fieldKey("dispatch", f)),
    async read(last = {}) {
      const f = await store.read(); const repoOf = projects()?.repoOf;
      const out: Record<string, unknown> = { [fieldKey("dispatch", "actions")]: f.actions ?? undefined, [fieldKey("dispatch", "asIs")]: f.asIs, [fieldKey("dispatch", "noTeam")]: f.noTeam === "last" ? undefined : f.noTeam };
      if (!repoOf) return { ...out, [`!${fieldKey("dispatch", "rules")}`]: true, [`!${fieldKey("dispatch", "bases")}`]: true };
      const repo = (pid: string) => repoOf.get(pid) ?? last[pid] ?? null; const rules: StoredEntries = {};
      for (const [team, project] of Object.entries(f.rules)) {
        rules[team] = { project, repo: repo(project) };
        if (rules[team].repo) out[fieldKey("dispatch", "rules", team)] = rules[team].repo; else out[`!${fieldKey("dispatch", "rules", team)}`] = true;
      }
      return { ...out, [`@${fieldKey("dispatch", "rules")}`]: rules, ...byRepository(fieldKey("dispatch", "bases"), f.bases, repo) };
    },
    async write(values) {
      const idsOf = projects()?.idsOf; const refused: string[] = [];
      await store.mutate(f => {
        for (const [k, v] of Object.entries(values)) {
          const p = parseKey(k)!;
          if (p.field === "actions") f.actions = v ?? null;
          else if (p.field === "asIs") f.asIs = v ?? undefined;
          else if (p.field === "noTeam") f.noTeam = (v as string | null) ?? "last";
          else if (p.field === "rules" && p.part) {
            const rules = { ...f.rules };
            if (v === null) delete rules[p.part];
            else { const id = idsOf?.get(String(v))?.[0]; if (!id) { refused.push(k); continue; } rules[p.part] = id; }
            f.rules = rules;
          } else if (p.field === "bases" && p.part) {
            const ids = idsOf?.get(p.part) ?? [];
            if (!ids.length) { refused.push(k); continue; }
            const bases = { ...f.bases };
            for (const id of ids) { if (v === null) delete bases[id]; else bases[id] = v as string; }
            f.bases = bases;
          }
        }
      });
      return refused;
    },
  };
}

/** Updates' mode, channel and What's new: written through the updater, so a change re-decides what's waiting. */
export function updatesAdapter(o: { read(): Promise<Record<string, unknown>>; write(next: Record<string, unknown>): Promise<void>; set(change: Record<string, unknown>): Promise<void> }): SyncAdapter {
  const fields = syncedFields("updates");
  return {
    store: "updates", families: fields.map(f => fieldKey("updates", f)),
    async read() { const f = await o.read(); return Object.fromEntries(fields.map(k => [fieldKey("updates", k), f[k]])); },
    async write(values) {
      const set: Record<string, unknown> = {}; const reset: string[] = [];
      for (const [k, v] of Object.entries(values)) { const f = parseKey(k)!.field; if (v === null) reset.push(f); else set[f] = v; }
      if (reset.length) { const f = { ...await o.read() }; for (const k of reset) delete f[k]; await o.write(f); }
      if (Object.keys(set).length) await o.set(set);
    },
  };
}
