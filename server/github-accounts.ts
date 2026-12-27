import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { ghAccounts, ghEnv } from "./github-api";
import { writeAtomic } from "./write-behind";

/**
 * GitHub accounts only Follow-up uses (invariant 1404, docs/prs.md#another-account). Each is signed in with the
 * computer's own gh, in a gh folder of Follow-up's (`gh/<login>/`), and never joins the computer's gh. gh keeps the token
 * with its normal storage and hands it out when asked; it is never written down here.
 *
 * gh's keyring has one entry every gh folder shares: the active account's token, which gh extensions read. A sign-in or
 * a sign-out in our folder changes it, so after each one the computer's gh is switched to the account active there right
 * then, which writes the entry back.
 *
 * What is on disk says what is still to do, so gh failing, gh not answering and the worker stopping all end the same way
 * (the table in docs/prs.md): `.new-…` is a sign-in, kept once an account is in it; `.old-…` is one to sign out and
 * delete; `put-back.json` stays until neither is left and the computer's gh was switched back. No answer is never "no account".
 */

/** From 2.75.0 plain `gh auth token` asks for the active account by name, so a sign-in here never shows in it. */
export const GH_LEAST = [2, 75] as const;
/** From 2.101.0 gh puts the one-time code on the clipboard of the computer it runs on by itself. An older gh may not know the flag that stops it. */
const GH_COPIES = "2.101";
export type AddAccount = "ok" | "old";
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const FRESH = ".new-", OLD = ".old-", NOTE = "put-back.json", PLAIN = "plain";
/** `code`: how gh exited; null when it couldn't run or was stopped before it answered. */
type Said = { code: number | null; out: string };
type Run = (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<Said>;
/** From 2.106 a sign-out asks GitHub to end the token first, and gh waits up to half a minute for that. */
const defaultRun: Run = (bin, args, env) => new Promise(done => execFile(bin, args, { env, timeout: args[1] === "logout" ? 45_000 : 15_000 }, (error, stdout, stderr) =>
  done({ code: !error ? 0 : typeof error.code === "number" ? error.code : null, out: `${stdout ?? ""}${stderr ?? ""}` })));
/** From 2.106 a sign-out also has git forget its saved login for the host, which is the computer's: git gets no helper to ask. */
const NO_GIT = "'credential.helper='";

/** gh's last line when it stopped for a reason of its own, without anything that looks like a code or a token. */
export function ghWhy(said: string): string | null {
  const line = said.split("\n").map(l => l.trim()).filter(l => l && !/one-time code|Open this URL|Press Enter/i.test(l)).at(-1);
  return line ? line.replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b|\b(?:gh[a-z]_|github_pat_)\w+|\b[0-9a-f]{40}\b/g, "…").slice(0, 200) : null;
}
type Deps = { dir: string; binary: () => string | null; env?: NodeJS.ProcessEnv; run?: Run; /** gh's host; a test has its own. */ host?: string };
/** `already`: the computer has the account, so nothing was added; with a keyring its login there is now the new one. */
type Ended = { login: string | null; already: boolean };
export type Opened = { env: NodeJS.ProcessEnv; /** Ends it. `keep` is asked again at the last moment: keep the account gh signed in to, or sign it out. */ close: (keep: () => boolean) => Promise<Ended> };

export class GithubAccounts {
  private env: NodeJS.ProcessEnv;
  private host: string;
  private run: Run;
  private logins = new Set<string>();
  /** The computer's gh couldn't be put back: the account it should have. */
  private failed: string | null = null;
  /** The folders of sign-ins under way: the note stays until the last one ends. */
  private live = new Set<string>();
  /** An account of the computer's that a sign-in replaced the login of, found when nobody waited for the answer any more. */
  private replaced: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** The `restore` waiting or under way. A gh that hangs takes long to give up, so there is never a second one in the queue. */
  private restoring: Promise<boolean> | null = null;
  constructor(private d: Deps) {
    this.env = d.env ?? process.env; this.host = d.host ?? "github.com"; this.run = d.run ?? defaultRun;
    for (const name of this.names()) if (LOGIN.test(name)) this.logins.add(name);
  }
  private get root() { return join(this.d.dir, "gh"); }
  private names(): string[] { try { return readdirSync(this.root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } }
  /** Folders a sign-in or a removal left half way. */
  private left(): string[] { return this.names().filter(n => n.startsWith(".") && !this.live.has(n)); }
  /** gh in the computer's own folder, or in one of ours. */
  private gh(args: string[], folder?: string): Promise<Said> {
    const bin = this.d.binary(); if (!bin) return Promise.resolve({ code: null, out: "" });
    const env = ghEnv(this.env);
    return this.run(bin, args, folder ? { ...env, GH_CONFIG_DIR: folder, GIT_CONFIG_PARAMETERS: NO_GIT } : env);
  }
  /** One change at a time: each reads the account active on the computer and writes it back. */
  private next<T>(work: () => Promise<T>): Promise<T> { const turn = this.queue.then(work, work); this.queue = turn.catch(() => undefined); return turn; }
  /** The account a folder's gh has active, from gh's own settings, nobody asked; null: gh says there is none; undefined: it didn't say, or couldn't read them. */
  private async active(folder?: string): Promise<string | null | undefined> {
    const { code, out } = await this.gh(["config", "get", "user", "--host", this.host], folder), login = out.split("\n")[0]!.trim();
    return code === 0 && LOGIN.test(login) ? login : code && /could not find key/.test(out) ? null : undefined;
  }
  /** The computer's own accounts; null when gh didn't say. */
  async own(): Promise<string[] | null> {
    const { code, out } = await this.gh(["auth", "status", "--hostname", this.host]), list = ghAccounts(out);
    return code === null ? null : list.length ? list : await this.active() === null ? [] : null;
  }

  /** Follow-up's own accounts, by name. */
  list(): string[] { return [...this.logins].sort((a, b) => a.localeCompare(b)); }
  /** The gh folder that keeps this account; null for one that isn't ours. */
  folder(login: string): string | null { return this.logins.has(login) ? join(this.root, login) : null; }
  /** The command that puts the computer's gh back, while Follow-up couldn't. */
  command(): string | null { return this.failed === null ? null : `gh auth switch --hostname ${this.host} --user ${this.failed}`; }
  /** The account whose login `restore` found replaced on the computer; said once. */
  already(): string | null { const login = this.replaced; this.replaced = null; return login; }
  /** Whether the computer's gh is that version or a newer one; null when it didn't say. */
  private async from(version: string): Promise<boolean | null> {
    const [major, minor] = version.split(".").map(Number) as [number, number];
    const said = /gh version (\d+)\.(\d+)/.exec((await this.gh(["--version"])).out);
    return said && (Number(said[1]) > major || Number(said[1]) === major && Number(said[2]) >= minor);
  }
  /** Whether another account can be added: not with a token set for Paseo (null), not before gh is new enough. */
  async can(): Promise<AddAccount | null> {
    if (this.env.GH_TOKEN || this.env.GITHUB_TOKEN) return null;
    const enough = await this.from(GH_LEAST.join("."));
    return enough === null ? null : enough ? "ok" : "old";
  }
  /** What a sign-in needs besides, so its code stays off the computer's clipboard. */
  async noClipboard(): Promise<string[]> { return await this.from(GH_COPIES) ? ["--clipboard=false"] : []; }

  /** gh has no login for one of ours any more, as after a sign-out on the computer. A keyring that is locked says the same, so only while it gives the computer's, or when gh kept ours in the folder's file. */
  async gone(login: string): Promise<boolean> {
    const { code, out } = await this.gh(["auth", "token", "--hostname", this.host, "--user", login], join(this.root, login));
    return !!code && /no oauth token/.test(out) && (existsSync(join(this.root, login, PLAIN)) || (await this.gh(["auth", "token", "--hostname", this.host, "--secure-storage"])).code === 0);
  }
  /** Whether gh keeps a folder's login in its own file, as where there is no keyring. From 2.108 an expiring one is under another name. */
  private inFile(folder: string): boolean { try { return /oauth_token["']?\s*:/.test(readFileSync(join(folder, "hosts.yml"), "utf8")); } catch { return false; } }
  /** Whether gh gives an account's token now. */
  private async given(login: string, folder?: string): Promise<boolean> { return (await this.gh(["auth", "token", "--hostname", this.host, "--user", login], folder)).code === 0; }

  private async note(was: string | null): Promise<void> { await mkdir(this.root, { recursive: true, mode: 0o700 }); await writeAtomic(join(this.root, NOTE), JSON.stringify({ was })); }
  private noted(): { was: string | null } | null {
    try { const { was } = JSON.parse(readFileSync(join(this.root, NOTE), "utf8")) as { was?: unknown }; return { was: typeof was === "string" && LOGIN.test(was) ? was : null }; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { was: null }; }
  }
  /** Writes the keyring's shared entry back: the account active on the computer now, not the one from before. */
  private async putBack(): Promise<void> {
    const active = await this.active();
    const ok = active === null || !!active && (await this.gh(["auth", "switch", "--hostname", this.host, "--user", active])).code === 0;
    if (!ok) { this.failed = active ?? this.noted()?.was ?? this.failed; return; }
    this.failed = null;
    if (!this.names().some(n => n.startsWith("."))) await rm(join(this.root, NOTE), { force: true });
  }
  /** Signs a folder's account out of gh's storage. gh keeps it when GitHub couldn't end the token (no connection, or ended already); then only here. */
  private async signOut(folder: string, login: string): Promise<void> {
    // gh says a sign-out worked also when it couldn't reach the keyring, and the login then stays there. Giving neither this account's token nor the computer's own is that.
    if (!await this.given(login, folder)) { const was = await this.active(); if (was && !await this.given(was)) throw new Error("no login can be read now, so nothing was signed out. If the computer's keyring is locked, unlock it, then try again."); }
    const args = ["auth", "logout", "--hostname", this.host, "--user", login];
    let said = await this.gh(args, folder);
    if (said.code && said.out.includes("--no-revoke")) said = await this.gh([...args, "--no-revoke"], folder);
    if (said.code !== 0 && await this.active(folder) !== null) throw new Error(`gh couldn't sign ${login} out (${said.code === null ? "no answer" : `exit ${said.code}`}). ${ghWhy(said.out) ?? ""}`.trim());
  }

  /** Opens an empty gh folder for a sign-in. Nothing starts unless the computer's own account can be written back after. */
  open(): Promise<Opened | "old" | "no-token"> {
    const tried = this.restoring;
    return this.next(async () => {
      const can = await this.can();
      if (can !== "ok") return can === "old" ? "old" : "no-token";
      // What the last worker left comes first: this one's note would take the place of its. Not twice in a row: a gh that hangs makes each try long.
      if (!tried && this.owed()) await this.recover();
      const was = await this.active();
      if (!was || this.failed !== null || !await this.given(was)) return "no-token";
      await this.note(was);
      const folder = await mkdtemp(join(this.root, FRESH)), name = basename(folder);
      this.live.add(name);
      let ended: Promise<Ended> | null = null;
      return { env: { ...ghEnv(this.env), GH_CONFIG_DIR: folder }, close: keep => ended ??= this.next(async () => {
        this.live.delete(name);
        try { return await this.settle(folder, keep); } finally { await this.putBack(); }
      }) };
    });
  }
  /** What a sign-in left in its folder: the account moves to its own, unless the computer has it already or nobody wants it. Throws while gh doesn't say; the folder then waits for `restore`. */
  private async settle(folder: string, keep: () => boolean): Promise<Ended> {
    const drop = async () => { if (basename(folder).startsWith(OLD)) return; const old = join(this.root, basename(folder).replace(FRESH, OLD)); await rename(folder, old); folder = old; };
    const end = async (login: string | null, already = false): Promise<Ended> => { await rm(folder, { recursive: true, force: true }); return { login, already }; };
    if (!keep()) await drop();
    const login = await this.active(folder);
    if (login === null) return end(null);
    const own = login && await this.own();
    if (!own) throw new Error("nothing yet. Follow-up asks it again.");
    if (own.includes(login)) return end(login, true);
    if (!keep()) {
      await drop();
      // Signed in again over one we have: gh's storage holds the new login, so only the folder goes.
      if (!this.logins.has(login)) await this.signOut(folder, login);
      return end(null);
    }
    // In one go, so no Cancel comes between the look at `keep` and the move.
    const home = join(this.root, login);
    if (this.inFile(folder)) writeFileSync(join(folder, PLAIN), "");
    rmSync(home, { recursive: true, force: true }); renameSync(folder, home);
    this.logins.add(login);
    return { login, already: false };
  }
  /** Removes one of ours. The computer's gh keeps its own login of the same account. */
  remove(login: string): Promise<void> {
    return this.next(async () => {
      const home = this.folder(login); if (!home) return;
      const own = await this.own(), was = await this.active();
      if (!own || was === undefined) throw new Error("The GitHub CLI didn't answer, so nothing was removed. Try again.");
      await this.note(was);
      // Stopped from here on, the next start finishes it.
      const old = join(this.root, `${OLD}${login}`); await rm(old, { recursive: true, force: true }); await rename(home, old);
      try {
        if (!own.includes(login)) await this.signOut(old, login).catch(async (error: unknown) => { await rename(old, home); throw error; });
        this.logins.delete(login); await rm(old, { recursive: true, force: true });
      } finally { await this.putBack(); }
    });
  }
  /** Something is still to do: a folder left half way, or the computer's gh to put back. */
  owed(): boolean { return this.failed !== null || this.left().length > 0 || !this.live.size && this.noted() !== null; }
  /** Finishes what a stopped worker, or a gh that failed or didn't answer, left. True when it kept a sign-in, also one again to an account that was here. */
  restore(): Promise<boolean> { return this.restoring ??= this.next(async () => this.owed() && await this.recover()).finally(() => { this.restoring = null; }); }
  private async recover(): Promise<boolean> {
    let kept = false;
    // A sign-in GitHub had already said yes to is kept; one it hadn't leaves an empty folder.
    for (const name of this.left()) await this.settle(join(this.root, name), () => name.startsWith(FRESH))
      // `.old-<login>` is a removal, which signed in to nothing.
      .then(e => { if (!e.login) return; if (!e.already) kept = true; else if (name !== OLD + e.login) this.replaced = e.login; }, () => undefined);
    await this.putBack();
    return kept;
  }
}
