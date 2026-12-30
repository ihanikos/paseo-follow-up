import { clipText } from "./clip-text";
import { outputNote, outputTail, type SavedOutput } from "./terminal-output";
/**
 * What the start script of an Open in terminal tab reports, and what the agent hears of it (invariant 1537,
 * `a-typed-command-reports-its-end`). Pure: server/terminal-runs.ts owns the files and the timers.
 */

/** Before an ask's own words on a row, while its command waits for the developer (`a-command-that-asks-says-so`). */
export const COMMAND_ASKS = "It asks you something: ";

/** How a run of an ask's command ended: its exit code, how long it took and when. On an open ask it failed; a run that worked settles the ask. */
export type CommandEnd = { /** Null: its terminal closed while it ran, so nobody knows. */ code: number | null; ms: number; at: string; /** The output was to go to the agent, and a sign-in in the middle kept it back. */ signIn?: boolean };
/** A command running from the card's Run (`run-on-the-card`): its terminal, and since when. */
export type CommandRun = { terminal: string; at: string; /** It waits for the developer (`a-command-that-asks-says-so`). */ asks?: boolean };

/** A command's leading words: env assignments and sudo skipped, up to the first flag, at most three. */
export function leadWords(command: string): string[] {
  const words = command.trim().split(/\s+/);
  while (words.length > 1 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || words[0] === "sudo")) words.shift();
  const lead: string[] = [];
  for (const w of words) { if (lead.length >= 3 || lead.length && w.startsWith("-")) break; lead.push(w); }
  return lead;
}

/** Whether what ran is the ask's command, edited or not. Anything else typed in that tab (`git status`) is not it. */
export function isTheCommand(asked: string, ran: string): boolean {
  return asked.trim() === ran.trim() || JSON.stringify(leadWords(asked)) === JSON.stringify(leadWords(ran));
}

export type TerminalEvent = { kind: "ready"; at: number; pid: number } | { kind: "start"; at: number; command: string } | { kind: "end"; at: number; code: number } | { kind: "other"; at: number };
/** The events file's whole lines; one still being written, or one that isn't ours, is left out. */
export function terminalEvents(text: string): TerminalEvent[] {
  return text.split("\n").slice(0, -1).flatMap((line): TerminalEvent[] => {
    const [kind, time, value = ""] = line.split(" "); const at = Number(time);
    if (!Number.isFinite(at) || !at) return [];
    if (kind === "start") return [{ kind, at, command: Buffer.from(value, "base64").toString("utf8").trim() }];
    if (kind === "other") return [{ kind, at }];
    if (!/^\d+$/.test(value)) return [];
    return kind === "ready" ? [{ kind, at, pid: Number(value) }] : kind === "end" ? [{ kind, at, code: Number(value) }] : [];
  });
}

export type TerminalEnd = { command: string; startedAt: number; endedAt: number; code: number };
/** Every run that ended, in order. A start without an end is still running (or its tab was closed). */
export function terminalEnds(events: readonly TerminalEvent[]): TerminalEnd[] {
  const ends: TerminalEnd[] = []; let start: Extract<TerminalEvent, { kind: "start" }> | null = null;
  for (const e of events) {
    if (e.kind === "start") start = e;
    else if (e.kind === "end" && start) { ends.push({ command: start.command, startedAt: start.at, endedAt: e.at, code: e.code }); start = null; }
  }
  return ends;
}

/** "12 s", "4 min 5 s", "1 h 3 min". */
export function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  const m = Math.floor(s % 3600 / 60);
  return m ? `${Math.floor(s / 3600)} h ${m} min` : `${Math.floor(s / 3600)} h`;
}

/** Words that say a secret is near: in a command, its output is not shared until the developer switches that on. */
export const SECRET_WORD = /pass(?:word|wd|phrase)?|secret|token|api[-_]?key|bearer|authorization|credential/i;
/** What the agent hears of a changed command: the words that ran, unless one the developer added may be a secret. */
export function changedNote(asked: string, ran: string): string | null {
  if (asked.trim() === ran.trim()) return null;
  const known = new Set(asked.split(/\s+/)), added = ran.split(/\s+/).filter(w => !known.has(w));
  const secret = added.some(w => SECRET_WORD.test(w) || /[A-Za-z0-9_+/=.-]{20,}/.test(w) && /\d/.test(w) && /[A-Za-z]/.test(w));
  return secret ? "The developer changed the command before running it (not shown: it may hold a secret)." : `The developer changed it before running it: ${clipText(ran, 500)}`;
}

/** The note that goes with Done. */
export function workedNote(asked: string, end: TerminalEnd, output: SavedOutput | null = null): string {
  return [`The command ran in a terminal and worked (exit code 0, ${took(end.endedAt - end.startedAt)}).`, changedNote(asked, end.command), outputNote(output)].filter(Boolean).join(" ");
}

/** The message after a failure, opening as Follow-up's own do so nobody reads it as the developer's words (shared/message-sender.ts). The ask stays open, so the agent is told what a new ask does to it. */
export function failedMessage(asked: string, end: TerminalEnd, output: SavedOutput | null = null): string {
  return [`Follow-up notice: the command you asked the developer to run failed: exit code ${end.code}${end.code === 130 ? " (stopped with Ctrl+C)" : ""} after ${took(end.endedAt - end.startedAt)}.`, `Command: ${asked}`, changedNote(asked, end.command),
    "Your ask is still open and the developer sees that it failed. If you can find and fix the cause yourself, do that, then ask again.", outputTail(output)].filter(Boolean).join("\n");
}

/** Told once while a Run still runs: a server never ends, and nobody but the agent knows whether this one should. */
export function stillMessage(asked: string, ms: number, output: SavedOutput | null = null): string {
  return [`Follow-up notice: the command you asked the developer to run is still running after ${took(ms)}.`, `Command: ${asked}`, outputTail(output, true),
    "Your ask stays open and you hear when it ends. If it is meant to keep running (a server, a watcher), go on with your work now. If it has to end first, wait for that; don't ask again."].filter(Boolean).join("\n");
}

/** The message after the developer stopped a Run: no failure, and nothing for him to do any more. */
export function stoppedMessage(asked: string, ms: number, output: SavedOutput | null = null): string {
  return [`Follow-up notice: the developer stopped the command you asked them to run, after ${took(ms)}. It didn't fail.`, `Command: ${asked}`,
    "Your ask is closed. Go on without it; ask again only if you still need it, and say why.", outputTail(output, true)].filter(Boolean).join("\n");
}

/** The message when the terminal of a Run closed before the command ended. */
export function lostMessage(asked: string): string {
  return `Follow-up notice: the command you asked the developer to run was stopped before it ended: its terminal closed. It may have done part of the work.\nCommand: ${asked}\nYour ask is still open and the developer sees this. Check what it did before you ask again.`;
}

/** Whether this shell can tell when a command starts and ends (server/terminal-shell.ts). macOS's own bash is too old to. */
export function shellReports(shell: string | undefined, platform: string): boolean {
  return !!shell && platform !== "win32" && /(?:^|\/)(?:bash|zsh)$/.test(shell) && !(platform === "darwin" && shell === "/bin/bash");
}
