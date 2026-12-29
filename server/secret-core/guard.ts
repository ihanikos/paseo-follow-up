// Vendored from paseo-plugin-kit v0.5.1-beta.4.3 (secret-core/guard.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: the guard. Decides whether an agent's tool call would put a secret's value into its
// own context. Pure apart from the `secretFor` lookup it is given. Imports only core files.
//
// What it is: a stop for accidental reads (Read on the file, `cat` of it, `echo "$(cat ...)"`).
// What it is not: a sandbox. An agent that can run commands can always find a way to print a
// value it is allowed to use. `findLeaks` is the backstop for that.
import type { SecretRef } from "./store.ts";
import { usageLines } from "./text.ts";

export interface ToolCall {
  /** The tool's name as the harness reports it: Read, Bash, Grep, Edit, ... */
  tool: string;
  input: Record<string, unknown>;
  cwd?: string;
}

export interface GuardContext {
  /** The store's root (absolute). Every path under it counts as secret. */
  root: string;
  /** The home folder, to expand `~` and `$HOME` in commands. */
  home: string;
  secretFor(path: string, cwd?: string): Promise<SecretRef | "root" | null>;
}

export type GuardDecision = { allow: true } | { allow: false; reason: string };

/** Tools whose path argument reads or changes a file's contents. Glob and ls only see names. */
const PATH_TOOLS: Record<string, string[]> = {
  read: ["file_path", "path"],
  edit: ["file_path"],
  multiedit: ["file_path"],
  write: ["file_path"],
  notebookedit: ["notebook_path"],
  notebookread: ["notebook_path"],
  grep: ["path"],
  view: ["path"],
};

/** Commands that only look at names or metadata, or delete. Using a path with them is fine. */
const SAFE_COMMANDS = new Set(["ls", "stat", "test", "[", "[[", "rm", "wc", "file", "chmod", "realpath", "readlink", "du", "find"]);
/** Commands that print what they're given: `echo "$(cat secret)"` prints the value. */
const PRINTERS = new Set(["echo", "printf", "print", "cat", "tee", "logger", "say"]);
/** Commands that print or copy what arrives on stdin: `cat < secret` reads it into the output. */
const STDIN_READERS = new Set([
  "cat", "less", "more", "head", "tail", "bat", "xxd", "od", "hexdump", "base64", "base32", "strings", "sed", "awk",
  "grep", "rg", "cut", "tr", "sort", "uniq", "nl", "tac", "rev", "fold", "column", "jq", "yq", "tee", "cp", "dd",
  "python", "python3", "node", "perl", "ruby", "sh", "bash", "zsh", "xargs", "openssl",
]);
/** Words that run the next word as the command. */
const PREFIXES = new Set(["sudo", "env", "exec", "time", "nohup", "command", "builtin", "nice", "export", "local", "declare", "readonly"]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `~`, `$HOME` and `${HOME}` spelled out, so a mention is found however it's written. */
function expandHome(command: string, home: string): string {
  return command
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
    .replace(/(^|[\s=:"'(<@])~(?=\/|$|\s)/g, (_match, lead: string) => lead + home);
}

/** The command word of a segment: past `VAR=value` assignments and runner words like `sudo`. */
function commandWord(segment: string): string {
  const words = segment.trim().split(/\s+/);
  for (const word of words) {
    const bare = word.replace(/^["'(]+/, "");
    if (!bare || /^[A-Za-z_][A-Za-z0-9_]*=/.test(bare) || PREFIXES.has(bare) || bare.startsWith("-")) continue;
    return bare.split("/").pop() ?? bare;
  }
  return "";
}

/** Splits a shell command at `;`, `&&`, `||`, `|` and newlines, outside `$( ... )`. Crude by design. */
function segments(command: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === "$" && command[i + 1] === "(") depth++;
    else if (char === ")" && depth > 0) depth--;
    if (depth === 0 && (char === ";" || char === "\n" || char === "|" || (char === "&" && command[i + 1] === "&"))) {
      out.push(current);
      current = "";
      if ((char === "|" && command[i + 1] === "|") || char === "&") i++;
      continue;
    }
    current += char;
  }
  out.push(current);
  return out.filter((segment) => segment.trim());
}

export function blockedText(name: string | null, path: string | null): string {
  // The first line is what a collapsed tool row shows: keep it short.
  const what = name ? `${name} is an attached secret.` : "this folder holds attached secrets.";
  return [
    `Blocked by the secrets guard: ${what}`,
    "Reading it would put the value in this conversation.",
    ...usageLines(path ?? "<path>"),
  ].join("\n");
}

export async function checkToolCall(call: ToolCall, context: GuardContext): Promise<GuardDecision> {
  const tool = call.tool.replace(/^.*__/, "").toLowerCase();
  const keys = PATH_TOOLS[tool];
  if (keys) {
    for (const key of keys) {
      const value = call.input[key];
      if (typeof value !== "string" || !value) continue;
      const hit = await context.secretFor(expandHome(value, context.home), call.cwd);
      if (hit) return { allow: false, reason: blockedText(hit === "root" ? null : hit.name, hit === "root" ? null : hit.path) };
    }
    return { allow: true };
  }
  if (tool !== "bash" && tool !== "shell" && tool !== "exec_command") return { allow: true };
  const raw = call.input.command ?? call.input.cmd;
  const command = Array.isArray(raw) ? raw.join(" ") : typeof raw === "string" ? raw : "";
  return checkCommand(command, context);
}

/** The shell half of the guard, exported for tests and for harnesses that only see commands. */
export async function checkCommand(rawCommand: string, context: GuardContext): Promise<GuardDecision> {
  const command = expandHome(rawCommand, context.home);
  const root = escape(context.root.replace(/\/+$/, ""));
  if (!new RegExp(root).test(command)) return { allow: true };
  const path = `["']?${root}[^\\s"'\`)]*["']?`;
  const substitution = new RegExp(`\\$\\(\\s*(?:cat(?:\\s+--)?\\s+|<\\s*)${path}\\s*\\)|\`\\s*cat\\s+${path}\\s*\``, "g");
  const flag = new RegExp(`(?:--[\\w-]*(?:file|key|cert|cacert|identity)[= ]|\\s-i\\s+)(?:[\\w.-]+=)?${path}`, "g");
  const at = new RegExp(`@${path}`, "g");
  const stdin = new RegExp(`(?:^|\\s)<\\s*${path}`, "g");
  const firstPath = command.match(new RegExp(`${root}[^\\s"'\`)]*`))?.[0] ?? null;
  const hit = firstPath ? await context.secretFor(firstPath) : null;
  const block = (): GuardDecision => ({
    allow: false,
    // Only a known secret's own path is suggested back. Anything else (the folder, a glob, `$ID`) gets `<path>`:
    // quoted into the usage lines, a non-literal path would not expand and would teach the wrong command.
    reason: blockedText(hit && hit !== "root" ? hit.name : null, hit && hit !== "root" ? hit.path : null),
  });
  for (const segment of segments(command)) {
    if (!new RegExp(root).test(segment)) continue;
    const word = commandWord(segment.replace(substitution, "SECRET"));
    if (SAFE_COMMANDS.has(word)) continue;
    const substituted = substitution.test(segment);
    substitution.lastIndex = 0;
    if (substituted && PRINTERS.has(word)) return block();
    const fedOnStdin = stdin.test(segment);
    stdin.lastIndex = 0;
    if (fedOnStdin && (STDIN_READERS.has(word) || word === "")) return block();
    const rest = segment.replace(substitution, "").replace(flag, "").replace(at, "").replace(stdin, "");
    // A mention that names nothing under the root (a placeholder in a heredoc, a deleted secret) reads nothing.
    for (const mention of rest.match(new RegExp(`${root}[^\\s"'\`)\\]]*`, "g")) ?? []) {
      if ((await context.secretFor(mention)) !== null) return block();
    }
  }
  return { allow: true };
}
