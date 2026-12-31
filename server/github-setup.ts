import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { GithubOff } from "../shared/github-setup";

/**
 * Whether GitHub is on for this host (invariant 110, `works-without-github`): the GitHub CLI installed, or an explicit
 * GH_TOKEN/GITHUB_TOKEN, and a token it can hand out. Every GitHub read (`githubApi`), write and agent tool asks here
 * first, so while GitHub is off nothing spawns gh, retries or logs on a timer.
 *
 * Cheap to ask: the answer is cached, and while GitHub is off it is checked again only when the host changed in a way
 * that could turn it on (a `gh` appeared on PATH, gh's hosts.yml was written by `gh auth login`, a token env var
 * appeared), looked at with a few stat calls at most every `LOOK_MS`. A token gh refuses later (`invalidate`) checks
 * once more. So installing gh and signing in is picked up without a restart.
 */
export const LOOK_MS = 30_000;

export type SetupState = { on: true; explicit: boolean } | { on: false; off: GithubOff };
type Run = (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
type Deps = { env?: NodeJS.ProcessEnv; now?: () => number; run?: Run; stat?: (path: string) => { mtimeMs: number; size: number; isFile: boolean } | null; read?: (path: string) => string };

const defaultStat = (path: string) => { try { const s = statSync(path); return { mtimeMs: s.mtimeMs, size: s.size, isFile: s.isFile() }; } catch { return null; } };
const defaultRead = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const defaultRun: Run = (bin, args, env) => new Promise((resolve, reject) => execFile(bin, args, { env, timeout: 15_000 }, (error, stdout) => error ? reject(error) : resolve(stdout)));

/** gh from 2.105 says so once, when GitHub won't renew a login; it deletes the login then, and later only says there is none. */
export const loginEnded = (error: unknown): boolean => { const e = error as { stderr?: unknown; message?: unknown } | null; return /\bthe token for \S+ has expired\b/.test(`${e?.stderr ?? ""} ${e?.message ?? ""}`); };
const hung = (error: unknown) => { const e = error as { killed?: boolean; signal?: string | null; code?: unknown } | null; return !!e && (e.killed === true || !!e.signal || e.code === "ETIMEDOUT"); };

export class GithubSetup {
  private state: SetupState | null = null;
  private checking: Promise<SetupState> | null = null;
  private print = "";
  private lookedAt = -Infinity;
  /** The last check found an account gh names but whose token it can't reach (a keyring out of reach). */
  private unreachable = false;
  /** gh said that a login ended, and has given none since: no login is there to unlock. */
  private over = false;
  private listeners = new Set<(state: SetupState) => void>();
  constructor(private deps: Deps = {}) {}
  private get env() { return this.deps.env ?? process.env; }
  private get now() { return (this.deps.now ?? Date.now)(); }
  private stat(path: string) { return (this.deps.stat ?? defaultStat)(path); }

  /** The gh binary token lookups run (never the ~/.local/bin wrapper): FOLLOW_UP_GH_BIN, /usr/bin/gh, else gh on PATH. Null when there is none. */
  binary(): string | null {
    const env = this.env;
    if (env.FOLLOW_UP_GH_BIN) return this.stat(env.FOLLOW_UP_GH_BIN)?.isFile ? env.FOLLOW_UP_GH_BIN : null;
    if (this.stat("/usr/bin/gh")?.isFile) return "/usr/bin/gh";
    for (const dir of (env.PATH ?? "").split(delimiter)) if (dir && this.stat(join(dir, "gh"))?.isFile) return join(dir, "gh");
    return null;
  }
  private mapPath() { const env = this.env; return env.GH_ACCOUNT_MAP || join(env.HOME || homedir(), ".config/gh/account-map"); }
  /** The accounts the account map names (owner account per line, `*` for the rest), in order, once each. */
  private mapAccounts(): string[] {
    const raw = (this.deps.read ?? defaultRead)(this.mapPath());
    const accounts = raw.split("\n").map(line => line.trim().split(/\s+/)).filter(([o, a]) => o && !o.startsWith("#") && a).map(([, a]) => a!);
    return [...new Set(accounts)].slice(0, 8);
  }
  private explicit() { return !!(this.env.GH_TOKEN || this.env.GITHUB_TOKEN); }
  private hostsPath() { const env = this.env; return join(env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "gh"), "hosts.yml"); }
  /** Changes with every write to gh's own file (a sign-in, a sign-out, a switch). */
  hosts(): string { const s = this.stat(this.hostsPath()); return s ? `${s.mtimeMs} ${s.size}` : ""; }
  /** Whether gh's own file names an active github.com account. `gh auth logout` takes the name out; a keyring out of reach doesn't. */
  private named(): boolean {
    let host = "";
    for (const line of (this.deps.read ?? defaultRead)(this.hostsPath()).split(/\r?\n/)) {
      const top = /^([^\s#][^:]*):/.exec(line);
      if (top) host = top[1]!.replace(/["']/g, "");
      else if (host === "github.com" && /^\s+user:\s*["']?[A-Za-z0-9]/.test(line)) return true;
    }
    return false;
  }
  /** What could turn GitHub on: the binary, gh's hosts.yml (written by gh auth login) and a token env var. */
  private fingerprint(): string {
    const hosts = this.stat(this.hostsPath());
    const map = this.stat(this.mapPath());
    return JSON.stringify([this.binary(), this.explicit(), hosts ? [hosts.mtimeMs, hosts.size] : null, map ? [map.mtimeMs, map.size] : null]);
  }
  private async probe(): Promise<SetupState> {
    this.unreachable = false;
    if (this.explicit()) return { on: true, explicit: true };
    const bin = this.binary();
    if (!bin) return { on: false, off: "missing" };
    const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...env } = this.env;
    const runEnv = { ...env, DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS || "unix:path=/nonexistent/gh-no-session-bus" };
    // Signed in means a token the reads can use, found the way they find one (ghTokens): gh's active account, else an
    // account the account map names (`gh auth token --user`), so a host with accounts but no active one is on.
    for (const account of [null, ...this.mapAccounts()]) {
      const answer = await (this.deps.run ?? defaultRun)(bin, ["auth", "token", ...(account ? ["--user", account] : [])], runEnv)
        .then(s => ({ token: s.trim() }), (error: unknown) => ({ error }));
      if ("token" in answer && answer.token) { this.over = false; return { on: true, explicit: false }; }
      if ("error" in answer && loginEnded(answer.error)) this.over = true;
      // A gh that never answered (timed out, killed) said nothing about signing in: unknown is not off (invariant 7),
      // so GitHub stays on and its reads answer as they would; only a gh that ran and refused can count as signed out.
      if ("error" in answer && hung(answer.error)) return { on: true, explicit: false };
    }
    // gh says "no oauth token found" both when nobody is signed in and when its keyring can't be reached (no session bus,
    // a keyring that fails at once). Its hosts.yml tells them apart: an account still named there is unknown, not off.
    this.unreachable = this.named();
    return this.unreachable ? { on: true, explicit: false } : { on: false, off: "signed-out" };
  }
  private set(next: SetupState) {
    const changed = JSON.stringify(next) !== JSON.stringify(this.state);
    this.state = next;
    if (changed) for (const listener of this.listeners) { try { listener(next); } catch { /* a listener's own problem */ } }
  }
  /** Checks again now (setup's Check again, a token GitHub refused). */
  check(): Promise<SetupState> {
    this.checking ??= (async () => {
      this.print = this.fingerprint(); this.lookedAt = this.now;
      const next = await this.probe();
      this.set(next);
      return next;
    })().finally(() => { this.checking = null; });
    return this.checking;
  }
  /**
   * The current answer, checked once on first use. While off, a look (stats only) at most every LOOK_MS; a changed
   * fingerprint checks again. Never spawns while nothing changed.
   */
  async current(): Promise<SetupState> {
    if (this.checking) return this.checking;
    if (!this.state) return this.check();
    if (!this.state.on && this.now - this.lookedAt >= LOOK_MS) {
      this.lookedAt = this.now;
      if (this.fingerprint() !== this.print) return this.check();
    }
    return this.state;
  }
  /** Whether gh gives no login because it ended, as far as gh said. */
  ended(): boolean { return this.over; }
  /** A read or a write heard it from gh. */
  noteEnded(): void { this.over = true; }
  /** Why GitHub is off as last known, without waiting (null: on, or not checked yet; unknown is not off). */
  off(): GithubOff | null { return this.state && !this.state.on ? this.state.off : null; }
  /** Whether a write can run: on, and a gh binary to run it. Null when it can, else why not. */
  async writeOff(): Promise<GithubOff | null> {
    const state = await this.current();
    if (!state.on) return state.off;
    return this.binary() ? null : "missing";
  }
  /**
   * A read found the token refused or gone: check again (once; a check in flight is shared). While gh can't reach its
   * login every read ends here, so an unchanged host is checked at most every LOOK_MS.
   */
  invalidate(): void {
    if (!this.state?.on || this.state.explicit) return;
    if (this.unreachable && this.now - this.lookedAt < LOOK_MS && this.fingerprint() === this.print) return;
    void this.check();
  }
  /** Called when the answer changes (the engine re-reads PRs at once when GitHub comes on). */
  onChange(listener: (state: SetupState) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
}

let shared: GithubSetup | null = null;
/** The worker's one answer, shared by every GitHub path. */
export function githubSetup(): GithubSetup { return shared ??= new GithubSetup(); }
