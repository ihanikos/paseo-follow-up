// Vendored from paseo-plugin-kit v0.5.1-beta.4.3 (secret-core/guard-service.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: the guard's wiring, shared by every plugin that writes to one secrets store.
//
// Paseo has no tool-call hook, so the guard is a Claude Code PreToolUse hook in every Claude config
// folder Paseo's agents use. The hook script asks the plugin over a unix socket whether a call reads
// a secret (checkToolCall). One guard per store root: the plugin holding the store's lease
// (claimGuard) installs the hook, serves the socket and appends agentRules(); any other plugin on
// the same root skips all three and takes over when the lease lapses. The hook is in the settings
// files only while the lease is held and a live secret exists, since it spawns node on every
// matched tool call. Imports only `node:` modules and core files.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverClaudeDirs, HOOK_SCRIPT, hookSource, installInto } from "./claude-hooks.ts";
import { checkToolCall } from "./guard.ts";
import type { SecretStore } from "./store.ts";
import { agentRules } from "./text.ts";

/** How often the holder renews its lease and re-checks whether there is anything to guard. */
export const LEASE_RENEW_MS = 30_000;
const SCAN_DEBOUNCE_MS = 60_000;
const DIRS_FILE = "guard-dirs.json";

export type GuardState = "on" | "idle" | "off" | "other-plugin" | "no-claude";

export interface SecretGuardOptions {
  /** This plugin's id: the lease's holder name and part of its socket's name. */
  pluginId: string;
  store: SecretStore;
  /** The daemon's Paseo home: only Claude processes this daemon started count when looking for config folders. */
  paseoHome: string;
  /** Whether this plugin may guard at all (a setting); off drops the lease and the hook at the next tick. */
  enabled?(): Promise<boolean>;
  log?(message: string): void;
}

/**
 * Unix socket paths are capped near 104 bytes. Under a long home the socket moves to a private
 * per-user folder in /tmp, named by a hash of the root.
 */
export async function guardSocketPath(root: string, pluginId: string): Promise<string> {
  const preferred = join(root, `guard-${pluginId}.sock`);
  if (Buffer.byteLength(preferred) <= 100) return preferred;
  const folder = join("/tmp", `paseo-secrets-${process.getuid?.() ?? "user"}`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  return join(folder, `${createHash("sha256").update(root).digest("hex").slice(0, 12)}-${pluginId}.sock`);
}

/** The guard for one plugin on one store: lease, socket and hook entries. */
export class SecretGuard {
  private socket: Server | null = null;
  private timer: NodeJS.Timeout | null = null;
  private installedDirs = new Set<string>();
  private lastScan = 0;
  private holding = false;
  /** The hook entry is in the Claude settings files: only while the lease is ours AND a live secret exists. */
  private armed = false;
  private stopped = false;
  private syncing: Promise<unknown> = Promise.resolve();
  /** The tick in flight: stop() waits for it, so a lease or socket it takes after the stop is given back. */
  private ticking: Promise<void> = Promise.resolve();
  private readonly options: SecretGuardOptions;

  constructor(options: SecretGuardOptions) {
    this.options = options;
  }

  private get root(): string {
    return this.options.store.root;
  }

  /** Takes the lease when it is free and renews it every LEASE_RENEW_MS. */
  async start(): Promise<void> {
    this.stopped = false;
    await this.tick();
    if (this.stopped) return;
    this.timer = setInterval(() => void this.tick(), LEASE_RENEW_MS);
    this.timer.unref?.();
  }

  /** The plugin stops: hook out of every folder it went into, socket closed, lease freed. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // A stop that lands mid-start (or mid-renewal) waits for that tick, then gives back what it took.
    await this.ticking;
    if (this.holding) await this.drop();
  }

  /** Whether this plugin holds the guard now (and so appends the rules and serves the hook). */
  get holds(): boolean {
    return this.holding;
  }

  /** The standing rules for this plugin's agents, or null when another plugin on this root appends them. */
  rules(): string | null {
    return this.holding ? agentRules(this.root) : null;
  }

  async status(): Promise<{ state: GuardState; holder: string | null; dirs: string[] }> {
    const enabled = this.options.enabled ? await this.options.enabled().catch(() => false) : true;
    const holder = await this.options.store.guardHolder().catch(() => null);
    let state: GuardState = "off";
    if (enabled) {
      if (holder && holder.pluginId !== this.options.pluginId) state = "other-plugin";
      else if (!this.armed) state = "idle";
      else state = this.installedDirs.size ? "on" : "no-claude";
    }
    return { state, holder: holder?.pluginId ?? null, dirs: [...this.installedDirs].sort() };
  }

  /** Renews (or takes, or gives up) the lease, then puts the hook in or takes it out. */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const run = this.ticking.then(() => this.renew());
    this.ticking = run;
    return run;
  }

  private async renew(): Promise<void> {
    if (this.stopped) return;
    try {
      const enabled = this.options.enabled ? await this.options.enabled() : true;
      if (!enabled) {
        if (this.holding) await this.drop();
        return;
      }
      const held = await this.options.store.claimGuard(this.options.pluginId);
      if (this.stopped) {
        // Stopped while claiming: stop() drops the lease once this tick ends; never open a socket now.
        if (held) this.holding = true;
        return;
      }
      if (held && !this.holding) {
        this.holding = true;
        await this.startSocket();
      } else if (!held && this.holding) {
        // Another plugin took the lease over (ours lapsed): it serves the same hook now.
        this.holding = false;
        this.armed = false;
        this.installedDirs.clear();
        await this.stopSocket();
      }
      // Also picks up secrets another plugin wrote to the shared root, and ones that just expired.
      await this.sync();
    } catch (error) {
      this.options.log?.(`guard: ${(error as Error).message}`);
    }
  }

  /** Call after a write or a removal: the hook goes in with the first live secret and out with the last. */
  async sync(): Promise<void> {
    if (this.stopped) return;
    const run = this.syncing.then(async () => {
      const at = Date.now();
      const live = this.holding && (await this.options.store.list((ref) => ref.expiresAt > at)).length > 0;
      if (live && !this.armed) {
        this.armed = true;
        await this.installHooks();
      } else if (!live && this.armed) {
        this.armed = false;
        await this.removeHooks();
      }
    });
    this.syncing = run.catch((error) => this.options.log?.(`guard: ${(error as Error).message}`));
    await this.syncing;
  }

  /** Before a turn: look for Claude config folders not seen yet (at most once a minute), while armed. */
  async scanForNewDirs(seen: Iterable<string> = []): Promise<void> {
    if (!this.armed || Date.now() - this.lastScan < SCAN_DEBOUNCE_MS) return;
    this.lastScan = Date.now();
    await this.installHooks(seen);
  }

  private async installHooks(seen: Iterable<string> = []): Promise<void> {
    const script = join(this.root, HOOK_SCRIPT);
    await rm(script, { force: true });
    await writeFile(script, hookSource(await guardSocketPath(this.root, this.options.pluginId), this.root), { mode: 0o600 });
    const known = await this.knownDirs();
    const dirs = await discoverClaudeDirs([...seen, ...known], this.options.paseoHome);
    for (const dir of dirs) {
      try {
        const result = await installInto(join(dir, "settings.json"), script, { storeRoot: this.root });
        if (result !== "skipped") this.installedDirs.add(dir);
      } catch (error) {
        this.options.log?.(`guard: ${dir}: ${(error as Error).message}`);
      }
    }
    await writeFile(join(this.root, DIRS_FILE), JSON.stringify([...this.installedDirs].sort(), null, 2) + "\n", { mode: 0o600 });
  }

  private knownDirs(): Promise<string[]> {
    return readFile(join(this.root, DIRS_FILE), "utf8").then((text) => JSON.parse(text) as string[], () => []);
  }

  private async drop(): Promise<void> {
    this.holding = false;
    this.armed = false;
    await this.stopSocket();
    await this.removeHooks();
    await this.options.store.releaseGuard(this.options.pluginId).catch(() => undefined);
  }

  /** Takes the entry out of every folder it went into; the lease and the socket stay. */
  private async removeHooks(): Promise<void> {
    for (const dir of new Set([...(await this.knownDirs()), ...this.installedDirs])) {
      await installInto(join(dir, "settings.json"), null, { storeRoot: this.root }).catch((error) => this.options.log?.(`guard: ${dir}: ${error.message}`));
    }
    this.installedDirs.clear();
    await rm(join(this.root, DIRS_FILE), { force: true });
    await rm(join(this.root, HOOK_SCRIPT), { force: true });
  }

  private async startSocket(): Promise<void> {
    const path = await guardSocketPath(this.root, this.options.pluginId);
    await rm(path, { force: true });
    const server = createServer({ allowHalfOpen: true }, (connection) => {
      let raw = "";
      connection.setEncoding("utf8");
      connection.setTimeout(5000, () => connection.destroy());
      connection.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 1_000_000) connection.destroy();
      });
      connection.on("end", async () => {
        let decision: { allow: boolean; reason?: string } = { allow: true };
        try {
          const call = JSON.parse(raw);
          decision = await checkToolCall(
            { tool: String(call.tool ?? ""), input: call.input ?? {}, cwd: typeof call.cwd === "string" ? call.cwd : undefined },
            { root: this.root, home: homedir(), secretFor: (p, cwd) => this.options.store.secretFor(p, cwd) },
          );
        } catch {
          // a malformed ask is allowed: the guard never breaks a tool call it doesn't understand
        }
        connection.end(JSON.stringify(decision));
      });
      connection.on("error", () => undefined);
    });
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(path, () => done());
    });
    await chmod(path, 0o600);
    this.socket = server;
  }

  private async stopSocket(): Promise<void> {
    const server = this.socket;
    this.socket = null;
    if (server) await new Promise<void>((done) => server.close(() => done()));
    await rm(await guardSocketPath(this.root, this.options.pluginId), { force: true }).catch(() => undefined);
  }
}
