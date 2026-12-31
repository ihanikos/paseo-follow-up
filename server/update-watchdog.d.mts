export type DaemonAuthInput = { home?: string | null };
export declare const PROBATION_MS: number;
export declare const LOAD_TIMEOUT_MS: number;
export declare const WATCH_EVERY_MS: number;
export type ProbationInput = { now: number; appliedAt: number; watchedFrom?: number; backAt?: number | null; awayAt?: number | null; to: string; plugin: { status: "running" | "disabled" | "failed" | "missing"; version: string | null; error: string | null }; heartbeat: { version: string; at: number; error: string | null } | null; probationMs?: number; loadTimeoutMs?: number };
export type ProbationVerdict = { verdict: "wait" } | { verdict: "ok" } | { verdict: "rollback"; reason: string };
export declare function probation(input: ProbationInput): ProbationVerdict;
/** `registry` present (even null): a copy that belongs to Paseo's plugin list; `route` says how it updates (absent: it moves to npm). `packageName`, `settingsRoot` and `npmRegistry` are then required. */
export type UpdateJob = { directory: string; pluginId: string; from: string; to: string; integrity: string; tarball: string; clientEntry: string; daemon: Record<string, unknown>; auth?: DaemonAuthInput; timing?: { probationMs?: number; loadTimeoutMs?: number; watchEveryMs?: number; reconnectMs?: number }; registry?: { url: string; id: string } | null; packageName?: string; settingsRoot?: string; route?: "npm" | "catalog" | "return"; /** The plugin list's version when a move to npm started. */ pin?: string | null; /** The hash of `from`, when it was recorded earlier (`return`). */ fromIntegrity?: string; npmRegistry?: string };
export declare const RECONNECT_MS: number;
export declare const SETTINGS_COPY: string, SWITCH_PENDING: string, CATALOG_HOME: string;
export declare function run(job: UpdateJob, io?: { connect?: () => Promise<unknown>; now?: () => number; sleep?: (ms: number) => Promise<void>; integrityOf?: (row: unknown) => Promise<string | null>; npmIntegrity?: (version: string) => Promise<string | null>; saveSettings?: () => Promise<void>; restoreSettings?: () => Promise<void> }): Promise<"failed" | "updated" | "rolled-back">;
export type MoveJob = { kind: "move"; directory: string; oldId: string; newId: string; packageName: string; version: string; registry?: { url: string; id: string } | null; settingsRoot: string; clientEntry: string; daemon: Record<string, unknown>; auth?: DaemonAuthInput; timing?: { probationMs?: number; loadTimeoutMs?: number; watchEveryMs?: number; reconnectMs?: number } };
export type MoveOutcome = "moved" | "move-failed" | "move-rolled-back" | "move-rollback-failed";
export declare function registrySources(registry: { url: string; id: string }): string[];
export declare function runMove(job: MoveJob, io?: { connect?: () => Promise<unknown>; now?: () => number; sleep?: (ms: number) => Promise<void>; copySettings?: () => Promise<void> }): Promise<MoveOutcome>;
export declare function jobClientOptions(job: { daemon: Record<string, unknown>; clientEntry: string; auth?: DaemonAuthInput }, clientId: string): Record<string, unknown>;
/** updates-replace-only-npm-installs: whether Paseo's row is an npm install (plain, or a registry's npm pin), the only kind the installer may replace. */
export declare function fromNpm(row: { installation?: { identity?: { kind?: string } } } | null | undefined): boolean;
/** The terminal reason when the installer finds a local, Git or unknown install and leaves it alone. */
export declare function leftAlone(row: { source?: string; installation?: { identity?: { kind?: string } } }): string;
