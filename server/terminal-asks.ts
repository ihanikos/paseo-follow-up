import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import { asksNow, SignInWait, type TerminalUse } from "../shared/terminal-asks";
import { isSignIn } from "../shared/terminal-screen";

/**
 * Notices that a command started with Run waits for the developer (`a-command-that-asks-says-so`). Linux only: it reads
 * which programs are in front in that terminal and what they sleep in from /proc. Elsewhere the card says Running, and
 * the developer can type all the same; only a sign-in's page is noticed there too, since that is read from its lines.
 *
 * One look a second while a Run runs (server/terminal-runs.ts), a few small files. The terminal's settings and its last
 * lines are read only when something changed and the command has gone quiet, so a server that waits for requests or
 * prints all day costs those files only.
 */
type Proc = { pid: number; group: number; front: number; name: string };
async function proc(pid: number): Promise<Proc | null> {
  const s = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""), at = s.lastIndexOf(")"); if (at < 0) return null;
  const f = s.slice(at + 2).split(" "); return { pid, group: Number(f[2]), front: Number(f[5]), name: s.slice(s.indexOf("(") + 1, at) };
}
/** At most this many programs are looked at. */
const PROCS = 64;
/** The programs in front in the shell's terminal, or none while the shell itself is. */
async function inFront(shell: number): Promise<Proc[]> {
  const top = await proc(shell); if (!top || top.front === top.group || top.front <= 0) return [];
  const found: Proc[] = [], next = [shell];
  for (let n = 0; next.length && n < PROCS; n++) {
    const pid = next.shift()!, p = pid === shell ? null : await proc(pid);
    if (p?.group === top.front) found.push(p);
    next.push(...(await readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch(() => "")).split(" ").map(Number).filter(Boolean));
  }
  return found;
}
/** What it printed so far and what it sleeps in. Another user's program (sudo) tells neither. */
async function looks(p: Proc): Promise<{ sign: string; printed: string; reads: boolean }> {
  const [io, wait] = await Promise.all([readFile(`/proc/${p.pid}/io`, "utf8").catch(() => ""), readFile(`/proc/${p.pid}/wchan`, "utf8").catch(() => "")]);
  const printed = `${p.pid} ${/^wchar: (\d+)/m.exec(io)?.[1] ?? ""}`;
  return { printed, sign: `${printed} ${/^rchar: (\d+)/m.exec(io)?.[1] ?? ""} ${wait}`, reads: wait === "wait_woken" };
}
const socket = async (p: Proc): Promise<boolean> => (await Promise.all((await readdir(`/proc/${p.pid}/fd`).catch(() => [])).slice(0, 256).map(f => readlink(`/proc/${p.pid}/fd/${f}`).catch(() => "")))).some(l => l.startsWith("socket:"));
const settings = (tty: string): Promise<string> => new Promise((done, no) => { execFile("stty", ["-a", "-F", tty], { timeout: 2_000, env: { ...process.env, LC_ALL: "C" } }, (e, out) => e ? no(e) : done(out)); });

/** One command's looks. `lines`: the end of its terminal. */
export class AskWatch {
  private sign = ""; private printed = ""; private judged = false; private past = 0; private asks = false;
  constructor(private readonly shell: number, private readonly command: string, private readonly lines: () => Promise<readonly string[] | null>, private readonly platform: string = process.platform,
    /** The sign-in it shows, if any. */ private readonly signIn = new SignInWait(command)) {}
  /** Whether nothing was printed since the last look. */
  quiet = false;
  async look(): Promise<boolean> {
    if (this.platform !== "linux") return isSignIn(this.command) && this.signIn.look(await this.lines() ?? [], { quiet: false, wrote: true, asked: false });
    const front = await inFront(this.shell); if (!front.length) return this.asks = false;
    const seen = await Promise.all(front.map(looks)), sign = seen.map(s => s.sign).join(), printed = seen.map(s => s.printed).join();
    const wrote = printed !== this.printed; this.quiet = !wrote; this.printed = printed;
    const same = sign === this.sign; this.sign = sign;
    // Its sign-in can end without a word (a-sign-in-comes-back-to-its-command).
    if (same && this.judged && this.signIn.past.size === this.past) return this.asks;
    this.past = this.signIn.past.size;
    this.judged = false;
    // While it prints it asks nothing. Once it asked, each change is judged at once, so a menu keeps asking between keys.
    // A sign-in is read all the same: many draw a spinner until the page is done.
    if (!same && !this.asks && !isSignIn(this.command)) return false;
    const tty = await readlink(`/proc/${this.shell}/fd/0`).catch(() => ""); if (!tty.startsWith("/dev/")) return this.asks = false;
    const set = await settings(tty), reading = front.filter((_, i) => seen[i]!.reads);
    const use: TerminalUse = { echo: !/\s-echo\b/.test(set), byLine: !/\s-icanon\b/.test(set), names: front.map(p => p.name),
      reads: !reading.length ? false : (await Promise.all(reading.map(socket))).every(Boolean) ? "maybe" : true };
    const lines = await this.lines() ?? [], asked = (same || this.asks) && asksNow(use, lines, this.command);
    this.asks = this.signIn.look(lines, { quiet: same, wrote, asked, cols: Number(/\bcolumns (\d+)/.exec(set)?.[1]) || undefined }) || asked; this.judged = same;
    return this.asks;
  }
}
