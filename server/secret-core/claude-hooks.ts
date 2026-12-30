// Vendored from paseo-plugin-kit v0.5.1-beta.4.3 (secret-core/claude-hooks.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// The guard's wiring into Claude Code: a PreToolUse hook entry in every Claude config folder that
// Paseo's Claude agents use, and a tiny hook script that asks this plugin (over a unix socket in
// the store root) whether a tool call reads a secret. Paseo has no tool-call hook of its own.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** Ends every hook command this guard owns, whichever plugin installed it. */
export const HOOK_MARKER = "# paseo-secrets-guard";
export const HOOK_MATCHER = "Read|Grep|Edit|MultiEdit|Bash|NotebookRead";
export const HOOK_SCRIPT = "guard-hook.mjs";

type Handler = { type?: string; command?: string; [key: string]: unknown };
type Group = { matcher?: string; hooks?: Handler[]; [key: string]: unknown };
export type ClaudeSettings = { hooks?: Record<string, Group[]>; [key: string]: unknown };

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** The script path as the hook spells it: from "$HOME" when under it, so a shared dotfiles settings file works on any machine. */
export function shellPath(script: string, home = homedir()): string {
  return inside(home, script) ? `"$HOME"/${quote(relative(home, script))}` : quote(script);
}

export function hookCommand(script: string, home = homedir()): string {
  const path = shellPath(script, home);
  return `if [ -f ${path} ]; then node ${path}; fi ${HOOK_MARKER}`;
}

/**
 * Adds or removes the guard's one PreToolUse entry, leaving every other hook as it was. Idempotent:
 * running it twice gives the same file. `script` null removes the entry.
 */
export function reconcileSettings(settings: ClaudeSettings, script: string | null, home = homedir()): ClaudeSettings {
  const next = structuredClone(settings);
  const mine = (hook: Handler) => typeof hook.command === "string" && hook.command.trimEnd().endsWith(HOOK_MARKER);
  const hooks = { ...(next.hooks ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    hooks[event] = groups
      .map((group) => (Array.isArray(group.hooks) ? { ...group, hooks: group.hooks.filter((hook) => !mine(hook)) } : group))
      .filter((group) => !Array.isArray(group.hooks) || group.hooks.length > 0);
    if (!hooks[event].length) delete hooks[event];
  }
  if (script) {
    hooks.PreToolUse = [...(hooks.PreToolUse ?? []), { matcher: HOOK_MATCHER, hooks: [{ type: "command", command: hookCommand(script, home), timeout: 5 }] }];
  }
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  return next;
}

/** The hook script. Plain JS, no imports beyond node:net: it asks the guard and fails open when nobody answers. */
export function hookSource(socket: string, root: string): string {
  const folder = root.replace(/\/+$/, "").split("/").pop() || "secrets";
  return `#!/usr/bin/env node
// Paseo secrets guard (installed by whichever plugin holds the store's guard lease).
// Asks the plugin whether this tool call would read a secret file. Fails open when the plugin is off.
import { connect } from "node:net";
const SOCKET = ${JSON.stringify(socket)};
const FOLDER = ${JSON.stringify(folder)};
let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let call;
try { call = JSON.parse(raw); } catch { process.exit(0); }
const tool = String(call.tool_name ?? "");
const input = call.tool_input ?? {};
// Shell calls are asked about only when they mention the secrets folder; path tools always (symlinks).
if (/^(Bash|shell)$/i.test(tool) && !JSON.stringify(input).includes(FOLDER)) process.exit(0);
const answer = await new Promise((done) => {
  const socket = connect(SOCKET);
  let reply = "";
  const timer = setTimeout(() => { socket.destroy(); done(null); }, 3000);
  socket.on("connect", () => socket.end(JSON.stringify({ tool, input, cwd: call.cwd ?? process.cwd() }) + "\\n"));
  socket.on("data", (data) => { reply += data; });
  socket.on("end", () => { clearTimeout(timer); try { done(JSON.parse(reply)); } catch { done(null); } });
  socket.on("error", () => { clearTimeout(timer); done(null); });
});
if (answer && answer.allow === false) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: String(answer.reason) } }));
}
process.exit(0);
`;
}

/**
 * The real path of `path`, also when it doesn't exist yet: resolves the nearest existing folder and keeps
 * the rest. Needed on macOS, where the temp dir sits under a symlink (/var -> /private/var).
 */
async function resolveReal(path: string): Promise<string> {
  const full = resolve(path);
  const rest: string[] = [];
  let at = full;
  for (;;) {
    const real = await realpath(at).catch(() => null);
    if (real !== null) return join(real, ...rest);
    const parent = dirname(at);
    if (parent === at) return full;
    rest.unshift(basename(at));
    at = parent;
  }
}

/** Writes a file at a settings path's target, so a symlinked settings file (dotfiles) stays a link. */
async function writeThrough(path: string, data: string): Promise<void> {
  const target = await realpath(path).catch(() => path);
  await mkdir(dirname(target), { recursive: true });
  const mode = await stat(target).then((s) => s.mode & 0o777, () => 0o600);
  const temp = join(dirname(target), `.${randomBytes(6).toString("hex")}.paseo-secrets.tmp`);
  const handle = await open(temp, "wx", mode);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, target);
}

/**
 * Adds (or removes, with `script` null) the guard's entry in one Claude settings file. Re-reads before
 * writing so a concurrent writer (another plugin, Claude itself) never loses its change; keeps one
 * backup of the file as it was before this plugin first touched it.
 */
export async function installInto(settingsPath: string, script: string | null, options: { home?: string; storeRoot: string }): Promise<"changed" | "unchanged" | "skipped"> {
  const home = options.home ?? homedir();
  // A store under the temp dir is a test or harness run: never touch a settings file outside it.
  const temp = await resolveReal(tmpdir());
  const target = await resolveReal(settingsPath);
  if (inside(temp, await resolveReal(options.storeRoot)) && !inside(temp, target)) return "skipped";
  for (let attempt = 0; attempt < 5; attempt++) {
    const original = await readFile(target, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (original === null && !script) return "unchanged";
    let settings: ClaudeSettings;
    try {
      settings = original ? JSON.parse(original) : {};
    } catch {
      return "skipped"; // a settings file we can't parse is the user's to fix; never overwrite it
    }
    const next = reconcileSettings(settings, script, home);
    if (JSON.stringify(settings) === JSON.stringify(next)) return "unchanged";
    if (original !== null) await copyFile(target, `${target}.paseo-secrets.bak`, constants.COPYFILE_EXCL).catch(() => undefined);
    if ((await readFile(target, "utf8").catch(() => null)) !== original) continue;
    await writeThrough(target, JSON.stringify(next, null, 2) + "\n");
    return "changed";
  }
  throw new Error(`${settingsPath} kept changing; the secrets guard will try again later.`);
}

/** A Claude config folder is one that holds Claude's own files, not just any folder an env var named. */
async function isClaudeDir(dir: string): Promise<boolean> {
  for (const name of ["settings.json", ".claude.json", ".credentials.json", "projects"]) {
    if (await lstat(join(dir, name)).then(() => true, () => false)) return true;
  }
  return false;
}

/**
 * The Claude config folders on this machine that Paseo's Claude agents may use: the daemon's own,
 * ~/.claude, any CLAUDE_CONFIG_DIR an agent was opened with, and (Linux) any a running Claude
 * process of this user has. Accounts plugins such as ZeroSub give each agent its own folder.
 */
export async function discoverClaudeDirs(seen: Iterable<string> = [], paseoHome?: string): Promise<string[]> {
  const found = new Set<string>();
  const add = (dir: string | undefined) => {
    if (dir?.trim()) found.add(resolve(dir.trim().replace(/^~(?=\/|$)/, homedir())));
  };
  add(process.env.CLAUDE_CONFIG_DIR);
  add(join(homedir(), ".claude"));
  for (const dir of seen) add(dir);
  if (platform() === "linux" && paseoHome) for (const dir of await runningClaudeDirs(paseoHome)) add(dir);
  const out: string[] = [];
  for (const dir of found) if (await isClaudeDir(dir)) out.push(dir);
  return out.sort();
}

/**
 * CLAUDE_CONFIG_DIR of this user's running `claude` processes that this daemon started (their
 * PASEO_HOME is ours), read from /proc. Another daemon's agents (a test harness) never count.
 */
async function runningClaudeDirs(paseoHome: string): Promise<string[]> {
  const uid = process.getuid?.();
  const dirs = new Set<string>();
  const pids = (await readdir("/proc").catch(() => [] as string[])).filter((name) => /^\d+$/.test(name));
  for (const pid of pids) {
    try {
      if (uid !== undefined && (await stat(`/proc/${pid}`)).uid !== uid) continue;
      const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
      if (!/(^|\/)claude(\0|$)|claude-code|@anthropic-ai\/claude/.test(cmdline)) continue;
      const environ = (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0");
      const home = environ.find((entry) => entry.startsWith("PASEO_HOME="))?.slice("PASEO_HOME=".length);
      if (!home || resolve(home) !== resolve(paseoHome)) continue;
      const match = environ.find((entry) => entry.startsWith("CLAUDE_CONFIG_DIR="));
      if (match) dirs.add(match.slice("CLAUDE_CONFIG_DIR=".length));
    } catch {
      // the process ended, or isn't ours
    }
  }
  return [...dirs];
}

export async function removeFile(path: string): Promise<void> {
  await rm(path, { force: true });
}
