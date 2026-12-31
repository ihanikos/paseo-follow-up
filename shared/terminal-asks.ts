/**
 * Whether a running command waits for the developer (`a-command-that-asks-says-so`), from what its terminal shows and
 * how its program reads the keys. Pure: server/terminal-asks.ts looks at the processes.
 */
import { isSignIn, signInsShown } from "./terminal-screen";

/** How the foreground program has the terminal. */
export type TerminalUse = {
  /** Its keys show as typed; off for a password. */ echo: boolean;
  /** It reads whole lines; off for a menu, an editor, a server with hotkeys. */ byLine: boolean;
  /** It sleeps in a read of the terminal. `maybe`: it holds a socket too, and the kernel names both waits the same. */ reads: boolean | "maybe";
  /** Its programs' names. */ names: readonly string[];
};

/** A line that stops where an answer goes: "Continue (Y/n)?", "code:", "[y/N]", ">>>", "Press Enter to open it...". */
const QUESTION = /(?:[?:>]|\[[^\]]*\]|\([^)]*\)|\bpress\b.*\.{3})\s*$/i;
/** A menu's own marks at the start of a line: a question mark, an arrow, a diamond. */
const MENU = /^\s*(?:\?\s|[\u276f\u203a\u25c6])/;
/** The words on the terminal ask for keys: its last line stops where an answer goes, or a menu stands there. `shown`: its lines that say something. */
export const asksInWords = (shown: readonly string[]): boolean => QUESTION.test(shown.at(-1) ?? "") || shown.slice(-12).some(l => MENU.test(l));
/** Programs that take the whole terminal and wait for keys. */
const FULL = new Set("vi vim nvim nano emacs less more most man pico micro hx".split(" "));

/** `lines`: the end of the terminal. `command`: the words that were typed; alone, nothing was asked yet. */
export function asksNow(use: TerminalUse, lines: readonly string[], command: string): boolean {
  if (use.byLine && !use.echo) return true;
  const shown = lines.map(l => l.trimEnd()).filter(Boolean), last = shown.at(-1) ?? "";
  if (!last || last.endsWith(command.trim())) return false;
  if (use.byLine) return use.reads === true || use.reads === "maybe" && QUESTION.test(last);
  return use.names.some(n => FULL.has(n)) || asksInWords(shown);
}

/** "Press Enter to open it in your browser...": answering it is only the way to the page. */
const PRESS = /\bpress\b/i;
/**
 * A sign-in waits for the developer although its program only waits for its network: somebody has to open that page.
 * It waits once its address or one-time code stands there and nothing new comes, and no longer when the command prints
 * on, when the code was typed back into the terminal, or when the pasted address was taken (`over`).
 */
export class SignInWait {
  /** Addresses and codes that are done with. */ readonly past = new Set<string>();
  private key: string | null = null; private after: string | null = null; private waits = false; private typing = false; private before = false; private shown: string[] = []; private readonly seen = new Set<string>();
  /** `known`: one was over before this worker started, so what stands there now is done with. */
  constructor(private readonly command: string, private known = false) {}
  /** Whether one that isn't over stands there. */
  get open(): boolean { return this.shown.some(k => !this.past.has(k)); }
  /** `printed`: the one that is done with, whether or not it was looked at yet, and what stood before it. A sign-in printed after it waits on. */
  over(printed?: string): void {
    const at = printed ? this.shown.indexOf(printed) : -1, after = !printed || at < 0 && !this.seen.has(printed) ? [] : this.shown.slice(at + 1).filter(k => signInsShown([k], false).length);
    for (const k of this.shown) if (!after.includes(k)) this.past.add(k);
    if (printed) this.past.add(printed);
    if (!this.open) { this.waits = this.typing = false; this.key = null; }
  }
  /** `quiet`: nothing happened since the last look. `wrote`: the program printed, so new words aren't the developer's own. `asked`: it asks in the terminal itself. */
  look(lines: readonly string[], { quiet, wrote, asked, cols }: { quiet: boolean; wrote: boolean; asked: boolean; cols?: number }): boolean {
    const all = signInsShown(lines, isSignIn(this.command) && !this.past.size, cols); this.shown = all.map(s => s.key); for (const k of this.shown) this.seen.add(k);
    // Its words can stand there a moment after they were written.
    const printed = wrote || this.before; this.before = wrote;
    if (this.known) { this.known = false; this.over(); }
    const now = all.filter(s => !this.past.has(s.key)).at(-1);
    if (!now) { if (this.waits) this.over(); return false; }
    if (now.key !== this.key) { this.key = now.key; this.after = null; this.waits = this.typing = false; }
    if (asked) { this.typing = !PRESS.test(lines.filter(l => l.trim()).at(-1) ?? ""); this.waits = false; this.after = null; return false; }
    if (this.typing || this.waits && printed && now.after !== this.after) { this.over(); return false; }
    this.waits ||= quiet || now.after === this.after; this.after = now.after; return this.waits;
  }
}

/** Words of commands that run until they are stopped: a server, a watcher, a log that is followed, a tunnel. */
const STAYS = /^(?:dev|serve|server|start|watch|preview|storybook|port-forward|runserver|proxy|tunnel|--watch|--follow|-f|-w)$|:(?:dev|serve|watch|start)$|^(?:dev|serve|watch|start):/i;
export function keepsRunning(command: string): boolean {
  const words = command.trim().split(/\s+/);
  if (/^(?:docker|podman|docker-compose)$/.test(words[0]!) && words.includes("up")) return !words.some(w => w === "-d" || w === "--detach");
  // "-f" follows a log; for most other programs it names a file or forces something.
  return words.slice(1).some(w => STAYS.test(w) && (!/^-[fw]$/.test(w) || /^(?:tail|journalctl|tsc)$/.test(words[0]!) || words.includes("logs")));
}
