import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { shellPath } from "./agent-hooks";

/**
 * Whether Codex runs Follow-up's hooks (a-hook-codex-doesnt-run-falls-back). Codex runs a hook from hooks.json only
 * after the developer reviews it in Codex's /hooks; a hook never reviewed, or changed since (its content hash moved:
 * Follow-up rewrote the command, or its place in the file), is skipped without a word. Then a Codex agent gets no
 * sync reminder, no needs_you nudge and no due tasks at its turn end, so the turn-end event covers it instead
 * (server/turn-end.ts), and the checks step tells the developer once (shared/onboarding.ts toolsCheck).
 *
 * Codex says it itself: its app server's `hooks/list` gives each hook its command, whether it is on and its
 * `trustStatus` (trusted, untrusted, modified, managed), computed by Codex. Follow-up never re-derives Codex's hash and
 * never reads config.toml or auth.json itself. A Codex too old for `hooks/list` has no review step: its hooks run.
 */

/** One hook as Codex's `hooks/list` gives it (only the fields read here). */
export type ListedHook = { key: string; eventName: string; command?: string | null; enabled?: boolean; trustStatus?: string };
/** Follow-up's five Codex hooks (server/agent-hooks.ts), as `hooks/list` names their events. */
export const FOLLOW_UP_CODEX_EVENTS = ["sessionStart", "userPromptSubmit", "postToolUse", "stop", "preToolUse"] as const;
export type CodexHookCheck = {
  /** Codex runs Follow-up's Stop hook: the hook gives the turn-end checks; false: the turn-end event does. */
  stopRuns: boolean;
  /** Follow-up's hook events Codex won't run (not there, off, not reviewed, or changed since review). */
  notRunning: string[];
};

const RUNS = new Set(["trusted", "managed"]);
/**
 * What Codex will run of Follow-up's hooks, from `hooks/list`. Follow-up's are the ones whose command runs `script`,
 * spelled the way the hook command spells it (`shellPath`: from $HOME under the home dir), never the raw absolute path. Pure.
 */
export function readCodexHooks(hooks: readonly ListedHook[], script: string, home: string = homedir()): CodexHookCheck {
  const path = shellPath(script, home);
  const ours = hooks.filter(h => typeof h.command === "string" && h.command.includes(path));
  // A Codex that lists hooks without a trust status has no review step: what it lists, it runs.
  const runs = (event: string) => ours.some(h => h.eventName === event && h.enabled !== false && (h.trustStatus === undefined || RUNS.has(h.trustStatus)));
  return { stopRuns: runs("stop"), notRunning: FOLLOW_UP_CODEX_EVENTS.filter(e => !runs(e)) };
}

/**
 * One question to Codex itself: a short-lived `codex app-server` (no model call, no login used), `initialize` then
 * `method`, then it exits. Null when this Codex doesn't know the method. Throws when Codex can't be run or doesn't
 * answer in time.
 */
export function codexRequest<T>(opts: { codexHome: string; command?: string; prefix?: string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number }, method: string, params: object): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.command ?? "codex", [...opts.prefix ?? [], "app-server"], { env: { ...(opts.env ?? process.env), CODEX_HOME: opts.codexHome }, stdio: ["pipe", "pipe", "ignore"] });
    let settled = false;
    const done = (error: Error | null, value?: T | null) => {
      if (settled) return; settled = true; clearTimeout(timer);
      child.kill();
      if (error) reject(error); else resolve(value ?? null);
    };
    const timer = setTimeout(() => done(new Error(`Codex didn't answer ${method} in time`)), opts.timeoutMs ?? 15_000);
    const send = (message: object) => { try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); } catch (error) { done(error as Error); } };
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 4_000_000) return done(new Error(`Codex's answer to ${method} was too large`));
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        let message: { id?: unknown; result?: T; error?: { code?: number; message?: string } };
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          if (message.error) return done(new Error(`Codex refused to start: ${message.error.message ?? "unknown error"}`));
          send({ method: "initialized" });
          send({ id: 2, method, params });
        } else if (message.id === 2) {
          // -32601: method not found, an older Codex.
          if (message.error) return message.error.code === -32601 ? done(null, null) : done(new Error(`Codex couldn't answer ${method}: ${message.error.message ?? "unknown error"}`));
          return done(null, message.result ?? null);
        }
      }
    });
    child.stdin.on("error", () => undefined);
    child.on("error", error => done(error));
    child.on("exit", () => done(new Error(`Codex exited before answering ${method}`)));
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "follow-up", version: "1" } } });
  });
}

/** Codex's own list of its hooks for `codexHome`. Null when this Codex has no `hooks/list` (older: no review step). */
export async function listCodexHooks(opts: { codexHome: string; command?: string; cwd?: string; timeoutMs?: number }): Promise<ListedHook[] | null> {
  const r = await codexRequest<{ data?: { hooks?: ListedHook[] }[] }>(opts, "hooks/list", { cwds: [opts.cwd ?? homedir()] });
  return r && (r.data ?? []).flatMap(entry => entry.hooks ?? []);
}

type CodexHooksDeps = {
  codexHome?: string;
  /** Follow-up's installed hook script (plugin-data/follow-up/agent-hook.mjs). */
  script: string;
  /** The home dir the hook command spells the script from (`shellPath`); the worker's own by default. */
  home?: string;
  list?: (codexHome: string) => Promise<ListedHook[] | null>;
  now?: () => number;
};
/** How often a check that failed (Codex didn't answer) is tried again while nothing on disk changes. */
export const CODEX_HOOKS_RETRY_MS = 10 * 60_000;

/** One Codex home's answer: what Codex said, when the files last looked like this, and a failed ask's time. */
type HomeCheck = { check: CodexHookCheck | null; seen: string | null; failedAt: number; running: Promise<void> | null };

/**
 * Whether Codex runs Follow-up's hooks now, per Codex home (an agent's provider settings can give it a CODEX_HOME other
 * than the worker's; `codexHomeFor` in index.server.ts), kept current at no standing cost: `refresh` (when a Codex
 * session opens, a Codex agent's turn starts, or setup's checks run with Codex on) asks Codex again only when that home's hooks.json or config.toml
 * changed since it last asked (a review, a reinstall, an edit), one check per home at a time, and never at worker start,
 * so a worker with Codex off never runs Codex.
 */
export class CodexHooks {
  /** The worker's own Codex home, where Follow-up installs its hooks first (server/agent-hooks.ts). */
  readonly codexHome: string;
  private homes = new Map<string, HomeCheck>();
  constructor(private d: CodexHooksDeps) { this.codexHome = d.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"); }

  private home(home: string): HomeCheck {
    let h = this.homes.get(home);
    if (!h) this.homes.set(home, h = { check: null, seen: null, failedAt: 0, running: null });
    return h;
  }
  /** True or false once Codex has said for this home; null until then (the hook is assumed to run, as before). */
  hooksRun(home = this.codexHome): boolean | null { const check = this.homes.get(home)?.check; return check ? check.stopRuns : null; }
  /** Follow-up's hook events Codex won't run in any home asked about, for the checks step; empty until Codex has said. */
  notRunning(): string[] { return [...new Set([...this.homes.values()].flatMap(h => h.check?.notRunning ?? []))]; }

  /**
   * `userHome`: the HOME Codex agents get (a HOME in Paseo's provider env for Codex), which the hook command's `$HOME`
   * expands to. Where the script isn't under it, Follow-up's hooks count as not running, so the turn-end event covers them.
   */
  refresh(home = this.codexHome, userHome?: string): Promise<void> {
    const h = this.home(home);
    h.running ??= this.ask(home, h, userHome ?? this.d.home).finally(() => { h.running = null; });
    return h.running;
  }

  private async ask(home: string, h: HomeCheck, userHome: string | undefined): Promise<void> {
    const print = `${await fingerprint(home)}|${userHome ?? ""}`;
    const now = (this.d.now ?? Date.now)();
    if (print === h.seen && (h.check || now - h.failedAt < CODEX_HOOKS_RETRY_MS)) return;
    try {
      const hooks = await (this.d.list ?? (codexHome => listCodexHooks({ codexHome })))(home);
      h.check = hooks === null ? { stopRuns: true, notRunning: [] } : readCodexHooks(hooks, this.d.script, userHome);
      h.failedAt = 0;
    } catch {
      // Codex didn't answer: keep what it said last (or nothing: the hook is assumed to run) and ask again later.
      h.failedAt = now;
    }
    h.seen = print;
  }
}

/** hooks.json's and config.toml's size and modified time: what a review, a reinstall or an edit changes. */
async function fingerprint(home: string): Promise<string> {
  const one = (name: string) => stat(join(home, name)).then(s => `${s.size}:${s.mtimeMs}`, () => "-");
  return `${await one("hooks.json")}|${await one("config.toml")}`;
}
