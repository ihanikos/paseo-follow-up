import { clipText } from "./clip-text";
/**
 * A command the developer has to run themselves (`ask-to-run-shows-the-command`): an agent's Action ask (needs_you
 * kind=action, or a task blocked with need=action) carries it as its own field, `command`. Every surface that shows the
 * ask draws it verbatim on one monospace line with Copy and, where the host can open terminals, Open in terminal, which
 * types it into a new terminal tab in that workspace and focuses the tab. It never presses Enter: the developer reviews
 * and runs it. So a command is one line; a multi-line one is refused at the tool, never joined or cut.
 */

/** The longest command a card takes: long enough for a real one-liner, short enough to read before running it. */
export const COMMAND_MAX = 500;

/** The tool's refusal for a command it can't type as one line, telling the agent what to send instead. */
export const COMMAND_LINES_ERROR = "command must be one line: Open in terminal types it without pressing Enter, so a newline would run part of it. Join the steps with && or put them in a script and pass its path.";

/**
 * What a command can't hold (`the-card-shows-what-runs`): Run presses Enter, so nothing in it may act in the terminal, be
 * invisible on the card or change the order its words are drawn in. Control characters (a tab, an escape), direction
 * marks, zero-width and other invisible characters, line separators. Letters of any language are fine. Spelled out,
 * since the phones' engine may not know \p{…}.
 */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]|\ud82f[\udca0-\udca3]|\ud834[\udd73-\udd7a]|[\udb40-\udb43][\udc00-\udfff]/;

/** Why a command can't be taken, or null when it can. Asked at the tool, and again right before it is typed. */
export function commandError(command: string): string | null {
  if (/[\r\n]/.test(command.trim())) return COMMAND_LINES_ERROR;
  const t = command.trim();
  if (!t) return "command is empty: give the one line the developer runs, or leave command out.";
  if (t.length > COMMAND_MAX) return `Keep command to ${COMMAND_MAX} characters, or put the steps in a script and pass its path.`;
  if (HIDDEN.test(t)) return "command has control characters or ones nobody can see (a tab, an escape, a direction mark, a zero-width space): what the card shows must be what runs. Give it as plain text, with spaces.";
  return null;
}

/** A taken command as stored: trimmed. Throws the tool's refusal otherwise. */
export function checkedCommand(command: string): string {
  const why = commandError(command);
  if (why) throw new Error(why);
  return command.trim();
}

const SHELL_FENCE = /```[ \t]*(?:sh|bash|shell|zsh|console|shell-session)[ \t]*\r?\n([\s\S]*?)\r?\n?```/gi;

/**
 * Back-compat (before `command`, the instructions said "commands to run: a ```sh block in context"): a context holding
 * exactly one shell code block of one line gives that line as the command, and the context keeps the rest. A leading
 * "$ " prompt is dropped. Two blocks, or a block of several lines, give none: nothing is guessed.
 */
const LEAD_IN = /(^|[.!?])\s*(?:please\s+|then\s+|just\s+)?(?:run|execute|type|paste)(?:\s+(?:this|it|the following|the command|this command))?(?:\s+in\s+(?:a|your|the)\s+terminal)?\s*$/i;

export function commandFromContext(context: string | null | undefined): { command: string; context: string | null } | null {
  if (!context) return null;
  const blocks = [...context.matchAll(SHELL_FENCE)];
  if (blocks.length !== 1) return null;
  const lines = blocks[0][1].split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const command = lines[0].replace(/^\$\s+/, "");
  if (commandError(command)) return null;
  const rest = context.replace(blocks[0][0], " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim().replace(/[:\s]+$/, "")
    // The lead-in that pointed at the block ("Run:", "Please run this:") goes with it: the card shows the command itself.
    .replace(LEAD_IN, "$1").trim();
  return { command, context: rest || null };
}

/** The slice of Paseo's plugin API Open in terminal uses (`paseo.terminals` on @getpaseo/plugin 0.21). */
export type TerminalRef = { kind: "terminal"; key: string; hostId: string; id: string };
export type TerminalApi = {
  create(options: { workspaceId: string; name?: string; command?: string; args?: string[] }): Promise<{ id: string; write(data: string): number; capture?(options?: { stripAnsi?: boolean }): Promise<{ lines?: readonly string[] }> }>;
  ref(terminal: TerminalRef): { focus?: () => void };
};

/**
 * Whether this host can open a terminal tab and focus it, so the card shows Open in terminal. Paseo before 0.21 has no
 * `terminals` on the plugin API, or a `ref` that can't focus; a read that throws counts as no. Copy shows either way.
 */
export function canOpenTerminal(terminals: unknown, hostId: string | null): terminals is TerminalApi {
  if (!hostId || !terminals || typeof terminals !== "object") return false;
  const t = terminals as Partial<TerminalApi>;
  if (typeof t.create !== "function" || typeof t.ref !== "function") return false;
  try { return typeof t.ref({ kind: "terminal", key: JSON.stringify([hostId, ""]), hostId, id: "" })?.focus === "function"; } catch { return false; }
}

/** A long folder with its middle left out: `~/work/…/services/checkout`. */
export function shortFolder(folder: string, max = 44): string {
  const parts = folder.split("/"); if (folder.length <= max || parts.length < 5) return folder;
  return `${parts.slice(0, 2).join("/")}/\u2026/${parts.slice(-2).join("/")}`;
}

/**
 * The app's own ref for a terminal, from its live list (`useTerminals()`, which gives the refs themselves), or null while the list hasn't heard of it. Paseo 0.21's app
 * finds a terminal to open by the ref's identity (its interned ref, never an equal object), so a ref built here would
 * be refused as "Terminal is no longer available".
 */
export function knownTerminal<R extends { hostId: string; id: string }>(list: readonly R[], hostId: string, id: string): R | null {
  return list.find(r => r.hostId === hostId && r.id === id) ?? null;
}

/**
 * The terminal tab's name: the command's leading words up to its first flag (`gh auth login --web` is "gh auth login"),
 * at most three words and 32 characters, env assignments skipped. Never a generic label.
 */
export function terminalName(command: string): string {
  const words = command.trim().split(/\s+/).filter(w => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const lead: string[] = [];
  for (const w of words) { if (w.startsWith("-") || lead.length >= 3) break; lead.push(w); }
  const name = (lead.length ? lead : words.slice(0, 1)).join(" ") || command.trim();
  return clipText(name, 32);
}

/** Which terminal a command was typed into, by workspace and command: a second Open in terminal focuses it again. */
export const commandKey = (workspaceId: string, command: string) => JSON.stringify([workspaceId, command]);

/**
 * Open in terminal: a terminal tab in the workspace (on its host: `create` is that host's API), named after the command,
 * the command typed in as literal text, and the tab focused (`focus(id)`, which throws until the app's list has the
 * terminal; it is retried for a few seconds). Never a newline or Enter: the developer reads it and runs it. A command
 * that isn't one line is refused here as well as at the tool.
 *
 * `typed` remembers the terminal each command went into. A second press focuses that terminal and types nothing; only
 * when it is gone (`alive` says false, or it can't be focused) does a new terminal get the command. A new terminal's
 * focus retries for about 15 seconds; if it still gives up the command is typed all the same (`focused: false`).
 *
 * Where it lands is checked by id (`open-in-terminal-lands-on-typed-tab`): a focus call that returns is not proof the
 * developer sees that tab (2026-12-20: Paseo accepted the focus and left an older terminal tab in front, so the
 * developer watched the wrong terminal). `landed(id)` reads which tab the app has in front: true when it is this
 * terminal's, false when it is another's, null when it can't tell (another host's workspace, a Paseo without the
 * layout API). While it says false, `front(id)` brings the tab forward itself and the check is read again, before the
 * command is typed and once more after. The result's `landed` is what the card may claim: only true says "in front".
 */
export async function openInTerminal(input: { create: TerminalApi["create"]; focus: (id: string) => void; workspaceId: string; command: string;
  typed: Map<string, string>; alive?: (id: string) => boolean | null; wait?: (ms: number) => Promise<void>;
  landed?: (id: string) => boolean | null; front?: (id: string) => void;
  /** The start script that reports the command's end (invariant 1537); null, an error or no answer in time opens a plain terminal. */
  prepare?: () => Promise<{ command: string; args: string[] } | null> }): Promise<OpenedTerminal> {
  const command = checkedCommand(input.command);
  const key = commandKey(input.workspaceId, command);
  const wait = input.wait ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  const focus = async (id: string) => {
    for (let tries = 1; ; tries++) {
      try { input.focus(id); return; } catch (error) { if (tries >= FOCUS_TRIES) throw error; await wait(FOCUS_RETRY_MS); }
    }
  };
  // Read where the developer is until the app shows this terminal in front, bringing it forward itself while another
  // tab is; false after that is a real miss, null that the app can't say.
  const land = async (id: string): Promise<boolean | null> => {
    if (!input.landed) return null;
    let seen: boolean | null = null;
    for (let tries = 0; tries < LAND_TRIES; tries++) {
      try { seen = input.landed(id); } catch { seen = null; }
      if (seen !== false || tries + 1 >= LAND_TRIES) return seen;
      if (tries === LAND_FRONT_AT) try { input.front?.(id); } catch { /* read again below */ }
      // Only between reads: a pause after the last one would return a stale "behind".
      await wait(LAND_RETRY_MS);
    }
    return seen;
  };
  const known = input.typed.get(key);
  if (known && input.alive?.(known) !== false) {
    try { await focus(known); return { id: known, reused: true, focused: true, landed: await land(known) }; } catch { /* closed since: type it into a new one */ }
  }
  input.typed.delete(key);
  const start = input.prepare ? await Promise.race([input.prepare().catch(() => null), wait(PREPARE_MS).then(() => null)]) : null;
  const terminal = await input.create({ workspaceId: input.workspaceId, name: terminalName(command), ...start });
  // Focus first: the tab's pane attaches and sizes the terminal, and the shell redraws its line on that resize. Input
  // typed before the resize would be drawn twice (the old line stays above the redrawn one).
  let focused = true;
  try { await focus(terminal.id); } catch { focused = false; }
  // Before typing: the developer is shown the tab that gets the command, or the card says it isn't in front.
  let landed = await land(terminal.id);
  // A new shell also echoes input that arrives before its prompt. Wait (up to a few seconds) until the screen has the
  // prompt and holds still, then type.
  if (typeof terminal.capture === "function") {
    let last = "", still = 0;
    for (let tries = 0; tries < PROMPT_TRIES; tries++) {
      const screen = await terminal.capture({ stripAnsi: true }).then(r => (r.lines ?? []).join("\n").trim(), () => "");
      still = screen && screen === last ? still + 1 : 0;
      // Ready: past the settle window the focused tab's pane needs to mount and size the terminal (the resize redraw),
      // and the last line ends like a prompt and held for two reads, or the screen held still for half a second.
      if (tries + 1 >= (focused ? SETTLE_READS : 0) && (still >= 2 && PROMPT_END.test(screen) || still >= 5)) break;
      last = screen;
      await wait(PROMPT_POLL_MS);
    }
  }
  terminal.write(command);
  // Remembered at once: another row pressed for the same command during the check below reuses this terminal.
  input.typed.set(key, terminal.id);
  // Read once more after the write: the prompt wait gives a late layout change (a pane mounting, a restore) time to move
  // the developer off the tab.
  if (input.landed) landed = await land(terminal.id);
  // A pane that mounts late (the app loads it on first use) still resizes the terminal after the write, and the shell's
  // redraw leaves the old line above the new one. Watch for a few seconds; if the command shows twice, Ctrl+L has the
  // shell clear the screen and draw the prompt with the typed command once. Ctrl+L runs nothing.
  const tidied = typeof terminal.capture === "function" ? { tidied: tidy(terminal as Required<typeof terminal>, command, wait) } : {};
  // Typed either way: a focus that gave up (the app's list slow to hear of the tab) leaves the tab in the tab bar.
  return { id: terminal.id, reused: false, focused, landed, ...tidied };
}

/** What Open in terminal did: the terminal typed into, and whether the app is confirmed to show it in front (`landed`). */
export type OpenedTerminal = { id: string; reused: boolean; focused: boolean; landed: boolean | null; tidied?: Promise<void> };

/** The words the card may say after Open in terminal: "in front" only when the landing was confirmed by id. */
export function typedClaim(landed: boolean | null): "front" | "unconfirmed" | "behind" {
  return landed === true ? "front" : landed === false ? "behind" : "unconfirmed";
}

/**
 * Whether the app has this terminal's tab in front, from Paseo's workspace layout (`useWorkspaceLayout(...).get()`):
 * the focused tab is the terminal panel for this id. Null when the layout has no tabs (a workspace the client doesn't
 * know on this host).
 */
export function terminalInFront(state: { tabs: readonly { id: string; panelId: string; params: Readonly<Record<string, unknown>> }[]; focusedTabId: string | null } | null | undefined, id: string): boolean | null {
  if (!state || !state.tabs.length) return null;
  const tab = terminalTab(state, id);
  return !!tab && state.focusedTabId === tab.id;
}

/** This terminal's tab in a workspace layout, or null. */
export function terminalTab<T extends { id: string; panelId: string; params: Readonly<Record<string, unknown>> }>(state: { tabs: readonly T[] }, id: string): T | null {
  return state.tabs.find(t => t.panelId === TERMINAL_PANEL && t.params.terminalId === id) ?? null;
}
export const TERMINAL_PANEL = "paseo/terminal";

async function tidy(terminal: { write(data: string): number; capture(options?: { stripAnsi?: boolean }): Promise<{ lines?: readonly string[] }> }, command: string, wait: (ms: number) => Promise<void>) {
  let cleared = 0;
  for (let tries = 0; tries < TIDY_READS && cleared < 2; tries++) {
    await wait(TIDY_POLL_MS);
    const flat = await terminal.capture({ stripAnsi: true }).then(r => (r.lines ?? []).map(l => l.trimEnd()).join(""), () => "");
    if (flat.split(command).length > 2) { terminal.write(CLEAR_SCREEN); cleared++; }
  }
}
const CLEAR_SCREEN = "\u000c", TIDY_READS = 20, TIDY_POLL_MS = 500;
const PROMPT_END = /[$#%>❯»➜]\s*$/;
const PREPARE_MS = 3_000;
const LAND_TRIES = 14, LAND_FRONT_AT = 3, LAND_RETRY_MS = 150;
const FOCUS_TRIES = 100, FOCUS_RETRY_MS = 150, PROMPT_TRIES = 60, PROMPT_POLL_MS = 100, SETTLE_READS = 12;
