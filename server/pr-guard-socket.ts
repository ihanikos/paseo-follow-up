import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { TOO_LONG, type ShellAnswer, type ShellCall } from "./pr-shell-guard";

/**
 * Where the agents' hook asks before a shell command runs (server/pr-guard-hook.mjs). One line in: the call. Out: `step`
 * at once when the command takes one, so the hook knows to wait, and then the answer. Only this OS user can reach it.
 */
const CALL_MAX = 2_000_000, PATH_MAX = 96;
const isCall = (x: unknown): x is ShellCall => { const c = x as ShellCall | null; return !!c && typeof c.agent === "string" && typeof c.command === "string" && typeof c.cwd === "string" && (c.id === undefined || typeof c.id === "string") && (c.repo === undefined || typeof c.repo === "string"); };

export class PrGuardSocket {
  private server: Server | null = null;
  private open = new Set<Socket>();
  private path: string | null = null;
  constructor(private directory: string, private guard: { takes(command: string): boolean; check(call: ShellCall, /** Whether the hook stopped waiting. */ gone: () => boolean): Promise<ShellAnswer> }) {}

  /** A socket's path has a length limit of about 104 bytes: under a long home it moves to a folder of this user's in the temp dir. */
  private async place(): Promise<string> {
    const near = join(this.directory, "pr-guard.sock");
    if (Buffer.byteLength(near) <= PATH_MAX) return near;
    const uid = process.getuid?.(), folder = join(tmpdir(), `follow-up-${uid ?? "user"}`);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const at = await lstat(folder);
    if (!at.isDirectory() || (uid !== undefined && at.uid !== uid)) throw new Error("the folder for the shell guard's socket belongs to somebody else");
    await chmod(folder, 0o700);
    return join(folder, `${createHash("sha256").update(this.directory).digest("hex").slice(0, 16)}.sock`);
  }
  async start(): Promise<void> {
    const path = await this.place();
    await rm(path, { force: true });
    const server = createServer(socket => this.serve(socket));
    await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(path, () => { server.off("error", fail); done(); }); });
    server.on("error", () => undefined);
    server.unref();
    this.server = server; this.path = path;
    await chmod(path, 0o600);
    await writeFileAtomic(join(this.directory, "pr-guard.json"), JSON.stringify({ socket: path }), { mode: 0o600, mkdir: true });
  }
  private serve(socket: Socket) {
    let raw = "", asked = false;
    this.open.add(socket);
    socket.setEncoding("utf8");
    socket.on("close", () => this.open.delete(socket));
    socket.on("error", () => undefined);
    const say = (line: object) => { if (!socket.destroyed) socket.write(JSON.stringify(line) + "\n"); };
    socket.on("data", (chunk: string) => {
      if (asked) return;
      raw += chunk;
      if (raw.length > CALL_MAX) {
        // The hook asks only about a command with one of the programs in it.
        asked = true; raw = "";
        say({ step: true }); say({ allow: false, reason: TOO_LONG }); socket.end();
        return;
      }
      const end = raw.indexOf("\n");
      if (end < 0) return;
      asked = true;
      let call: unknown; try { call = JSON.parse(raw.slice(0, end)); } catch { /* not a call */ }
      raw = "";
      if (!isCall(call) || !this.guard.takes(call.command)) { say({ allow: true }); socket.end(); return; }
      say({ step: true });
      void this.guard.check(call, () => socket.destroyed).then(answer => { say(answer); socket.end(); }, () => socket.destroy());
    });
  }
  async stop(): Promise<void> {
    const server = this.server, path = this.path;
    this.server = null;
    if (!server || !path) return;
    // The next worker may have written its own already: only this one's goes, with its socket.
    for (const s of this.open) s.destroy();
    await new Promise<void>(done => server.close(() => done()));
  }
}
