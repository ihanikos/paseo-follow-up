/**
 * Whether a running command waits for the developer (`a-command-that-asks-says-so`), from what its terminal shows and
 * how its program reads the keys. Pure: server/terminal-asks.ts looks at the processes.
 */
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
/** Programs that take the whole terminal and wait for keys. */
const FULL = new Set("vi vim nvim nano emacs less more most man pico micro hx".split(" "));

/** `lines`: the end of the terminal. `command`: the words that were typed; alone, nothing was asked yet. */
export function asksNow(use: TerminalUse, lines: readonly string[], command: string): boolean {
  if (use.byLine && !use.echo) return true;
  const shown = lines.map(l => l.trimEnd()).filter(Boolean), last = shown.at(-1) ?? "";
  if (!last || last.endsWith(command.trim())) return false;
  if (use.byLine) return use.reads === true || use.reads === "maybe" && QUESTION.test(last);
  return use.names.some(n => FULL.has(n)) || QUESTION.test(last) || shown.slice(-12).some(l => MENU.test(l));
}

/** Words of commands that run until they are stopped: a server, a watcher, a log that is followed, a tunnel. */
const STAYS = /^(?:dev|serve|server|start|watch|preview|storybook|port-forward|runserver|proxy|tunnel|--watch|--follow|-f|-w)$|:(?:dev|serve|watch|start)$|^(?:dev|serve|watch|start):/i;
export function keepsRunning(command: string): boolean {
  const words = command.trim().split(/\s+/);
  if (/^(?:docker|podman|docker-compose)$/.test(words[0]!) && words.includes("up")) return !words.some(w => w === "-d" || w === "--detach");
  // "-f" follows a log; for most other programs it names a file or forces something.
  return words.slice(1).some(w => STAYS.test(w) && (!/^-[fw]$/.test(w) || /^(?:tail|journalctl|tsc)$/.test(words[0]!) || words.includes("logs")));
}
