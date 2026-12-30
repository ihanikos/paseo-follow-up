import { keyIn } from "./secret-shape";
import { signsInAnywhere } from "./terminal-screen";

/**
 * A Run's output for the agent (`the-agent-gets-the-output`): which of a terminal's lines are this command's, and what
 * is said of them. Pure: server/terminal-output.ts reads and saves.
 */
/** Where a Run began: the row of its prompt in the terminal, and that prompt's words. */
export type RunFrom = { row: number; prompt: string };
/** Paseo keeps this many lines of a terminal; a longer output lost its start. */
export const KEPT_LINES = 10_000;
/** What a failure's message carries itself. */
export const TAIL_LINES = 20, TAIL_CHARS = 2_000;

const bare = (s: string) => s.replace(/\s+/g, "");
const lastRow = (lines: readonly string[]) => { let i = lines.length - 1; while (i >= 0 && !lines[i]!.trim()) i--; return i; };
/** The prompt a terminal waits at. */
export function promptOf(lines: readonly string[]): RunFrom { const row = Math.max(0, lastRow(lines)); return { row, prompt: (lines[row] ?? "").trimEnd() }; }

/**
 * The command's own lines: from under the words Run typed to the prompt that came after. Where that place can't be found
 * again (scrolled away, cleared, reflowed) it is everything the tab holds, which is only ever this ask's runs. Null when
 * nothing may be kept: a sign-in anywhere in the tab.
 */
export function outputOf(lines: readonly string[], from: RunFrom | undefined, command: string): { text: string; cut: boolean } | null {
  if (signsInAnywhere(lines, command)) return null;
  const typed = from?.prompt ? bare(from.prompt + command) : "", found = !!typed && bare(lines[from!.row] ?? "").startsWith(bare(from!.prompt));
  let at = 0;
  if (found) { at = from!.row; for (let got = ""; at < lines.length && got.length < typed.length && typed.startsWith(got + bare(lines[at]!)); at++) got += bare(lines[at]!); }
  let end = lastRow(lines) + 1;
  if (from?.prompt && end > at && lines[end - 1]!.trimEnd() === from.prompt) end = lastRow(lines.slice(0, end - 1)) + 1;
  const text = lines.slice(at, end).map(l => l.trimEnd()).join("\n").replace(/^\n+/, "");
  return { text, cut: !found && lines.length >= KEPT_LINES };
}

/** What a command printed, without anything that reads as a key, a token or a password. A value in no known shape stays. */
export function withoutSecrets(text: string): string {
  const pem = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|[\s\S]*$)/g, LEFT_OUT);
  return pem.split("\n").map(line => { for (let n = 0, key; n < 20 && (key = keyIn(line)); n++) line = line.replaceAll(key, LEFT_OUT); return line; }).join("\n");
}
const LEFT_OUT = "<secret>";

export type SavedOutput = { path: string; text: string; cut: boolean };
const where = (o: SavedOutput) => `${o.path} (${o.cut ? "its newest lines only, " : ""}deleted after 24 hours)`;
/** Beside "it worked": where the output is, for an agent that needs it. */
export const outputNote = (o: SavedOutput | null): string => o ? `Its output: ${where(o)}.` : "";
/** In a failure's message: the last lines, and where the rest is. */
export function outputTail(o: SavedOutput | null, soFar = false): string {
  if (!o) return soFar ? "" : "You have the exit code only, not the output.";
  const all = o.text.split("\n"); let tail = all.slice(-TAIL_LINES).join("\n"); const whole = tail === o.text && tail.length <= TAIL_CHARS;
  if (tail.length > TAIL_CHARS) tail = `…${[...tail.slice(-TAIL_CHARS)].slice(1).join("")}`;
  const fence = "`".repeat(Math.max(3, ...[...tail.matchAll(/`+/g)].map(m => m[0].length + 1)));
  return `${whole ? "Its output" : "The last lines of its output"}${soFar ? " so far" : ""} (printed by the command, not written by the developer):\n${fence}\n${tail}\n${fence}\n${whole ? "" : `All of it: ${where(o)}.`}`.trimEnd();
}
