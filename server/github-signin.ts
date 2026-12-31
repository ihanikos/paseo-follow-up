import { spawn } from "node:child_process";
import { cacheAge } from "../shared/cache-age";
import { GithubOffError, isGithubOff } from "../shared/github-setup";
import { GITHUB_CODE_MS, type GithubLogin, type GithubSignInView, type GithubStep } from "../shared/github-signin";
import { GithubAuthError, ghEnv, hasKeyring, type AccountReads } from "./github-api";
import type { GithubSetup } from "./github-setup";
import { ghWhy, type AddAccount, type GithubAccounts, type Opened } from "./github-accounts";

/**
 * Signing in to GitHub from Settings (invariant 1304, docs/prs.md#signing-in-from-settings): runs
 * `gh auth login --web` on a person's press and passes on its one-time code. gh asks GitHub, keeps the token and is
 * what every read uses afterwards; the token never comes here. A login that works is never touched: gh starts only
 * once there is no login, or GitHub refused every one there is. Another account is added beside it for Follow-up alone
 * (server/github-accounts.ts).
 */

/** A look at the login is good for this long: each asks GitHub who the login is. */
export const LOOK_AGAIN_MS = 60_000;
/** The tick stays on the page this long after a sign-in. */
export const DONE_MS = 10 * 60_000;
/** gh stops by itself when the code runs out; this much later it is stopped. */
const GRACE_MS = 30_000;
/** gh says the code within a second or two; without one by then, it never will. */
const CODE_WAIT_MS = 30_000;
/** What gh still owes (GithubAccounts.owed) is tried again this long after the last try ended, while the page is open. */
export const RETRY_MS = 5_000;
/** How often gh's list of accounts is looked at (one stat) while the code of the computer's own sign-in waits. */
const HOSTS_MS = 1_000;
/** What gh said before it wrote that list has been read by then. */
const HEAR_MS = 200;

type Child = { stdout: NodeJS.ReadableStream | null; stderr: NodeJS.ReadableStream | null; kill(): unknown; on(event: "error", fn: (e: Error) => void): unknown; on(event: "close", fn: (code: number | null) => void): unknown };
type Deps = {
  setup: Pick<GithubSetup, "current" | "check" | "binary"> & Partial<Pick<GithubSetup, "hosts" | "ended">>;
  api: Pick<AccountReads, "accounts" | "restAs" | "forget">;
  /** The accounts only Follow-up uses. */
  added?: Pick<GithubAccounts, "list" | "own" | "can" | "gone" | "command" | "open" | "remove" | "owed" | "restore" | "already" | "noClipboard"> | null;
  /** This computer's name, when Follow-up knows several. */
  computer?: () => string | null;
  /** GitHub just came on: read the PRs now. */
  onSignedIn?: () => void;
  env?: NodeJS.ProcessEnv;
  /** Whether gh, run from here, can reach the computer's keyring. */
  keyring?: () => boolean;
  now?: () => number;
  start?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Child;
  /** gh's host; a test signs in to its own. */
  host?: string;
};
const why = (error: unknown) => ghWhy(error instanceof Error ? error.message : String(error));
const step = (state: GithubStep["state"], more: Partial<Omit<GithubStep, "state">> = {}): GithubStep => ({ state, add: false, code: null, minutes: null, login: null, why: null, ...more });

/** gh's one-time code, in both of its lines: from 2.101 it says another one where it can put the code on the clipboard. */
export const GH_CODE = /one-time code:? *\(?([A-Z0-9]{4}-[A-Z0-9]{4})\b/i;
/** How a sign-in that gh gave up on ended, from its words (gh 2.100.0). */
export function ghEnded(said: string): GithubStep {
  if (/access_denied/i.test(said)) return step("denied");
  if (/context deadline exceeded|expired_token|code (has )?expired/i.test(said) && /one-time code/i.test(said)) return step("expired");
  if (/dial tcp|no such host|connection refused|network is unreachable|TLS handshake|i\/o timeout|error connecting/i.test(said)) return step("offline");
  return step("failed", { why: ghWhy(said) });
}

export class GithubSignIn {
  private now: () => number;
  private env: NodeJS.ProcessEnv;
  private step: GithubStep | null = null;
  private until = 0;
  private doneAt = 0;
  private child: Child | null = null;
  /** Counts presses and stops: a press that was cancelled while gh was still being asked starts nothing. */
  private turn = 0;
  private looked: { at: number; login: Promise<GithubLogin> } | null = null;
  /** What the last look said; null until the first one ends. */
  private known: GithubLogin | null = null;
  private names: string[] = [];
  private lost = new Set<string>();
  private canAdd: AddAccount | null = null;
  private checking: Promise<void> | null = null;
  /** Work on Follow-up's own accounts under way: the page keeps reading until it ended. */
  private busy = 0;
  /** The try to finish what is owed that is under way: only one at a time, however often the page reads. */
  private trying: Promise<void> | null = null;
  /** When the last one ended. */
  private triedAt = 0;
  private removing = new Set<string>();
  /** Why an account couldn't be removed. */
  private kept = new Map<string, string>();
  constructor(private d: Deps) { this.now = d.now ?? Date.now; this.env = d.env ?? process.env; }

  /** `on` unless there is no login at all, GitHub refused each one, or gh gave no token (a locked keyring) and no other works. No answer from GitHub is not a refusal, nor is a missing token, unless gh said that the login ended. */
  private async ask(): Promise<GithubLogin> {
    const state = await this.d.setup.current();
    if (!state.on) return state.off;
    const ask = async (account: string | null): Promise<"on" | "refused" | "no-token"> => {
      try { await this.d.api.restAs(account, "user"); return "on"; } catch (error) {
        if (isGithubOff(error)) throw error;
        return !(error instanceof GithubAuthError) ? "on" : error.noToken && !this.d.setup.ended?.() ? "no-token" : "refused";
      }
    };
    const active = await ask(null);
    // gh gave no token because it was signed out meanwhile: the read had the setup look again, so this says so now.
    const since = await this.d.setup.current();
    if (!since.on) return since.off;
    if (active === "on") { this.names = state.explicit ? [] : await this.computers() ?? this.names; return "on"; }
    if (state.explicit) return "variable";
    // gh's active account doesn't work; any other one of the computer's that does is a login too (invariant 394). Asked together: a gh that is stuck takes its whole time limit for each.
    const accounts = await this.computers();
    if (!accounts) return active === "no-token" ? active : "on";
    this.names = accounts;
    const said = [active, ...await Promise.all(accounts.map(ask))];
    return said.includes("on") ? "on" : said.includes("no-token") ? "no-token" : "refused";
  }
  /** The computer's own accounts, without the ones only Follow-up has; null: nobody said. */
  private computers(): Promise<string[] | null> { return this.d.added?.list().length ? this.d.added.own() : this.d.api.accounts().catch(() => null); }
  /** What only the section draws: whether another account can be added, and which of Follow-up's own GitHub refuses. */
  private async askAdded(login: GithubLogin): Promise<GithubLogin> {
    const { added, api } = this.d; if (!added || login !== "on") { this.canAdd = null; return login; }
    this.canAdd = await added.can();
    const lost = new Set<string>();
    for (const account of added.list()) await api.restAs(account, "user").catch(async (error: unknown) => { if (error instanceof GithubAuthError && (!error.noToken || await added.gone(account))) lost.add(account); });
    this.lost = lost;
    return login;
  }
  private login(fresh = false): Promise<GithubLogin> {
    if (!this.looked || fresh || cacheAge(this.now(), this.looked.at) >= LOOK_AGAIN_MS) {
      const login = this.ask().catch((error: unknown): GithubLogin => error instanceof GithubOffError ? error.off : "on").then(l => this.askAdded(l).catch(() => l));
      const look = this.looked = { at: this.now(), login };
      // While GitHub is off a look is only a few stats: ask each time, so a gh installed or signed in elsewhere shows by itself (GithubSetup's LOOK_MS).
      void login.then(l => { if (this.looked !== look) return; this.known = l; if (l === "missing" || l === "signed-out") { this.looked = null; this.names = []; } });
    }
    return this.looked.login;
  }
  /** What is known now, without waiting on gh or GitHub (tests/rpc-ack.test.ts); a look that is due runs behind it. */
  view(): GithubSignInView {
    void this.login();
    const login = this.known;
    // Only when nothing newer is on the row: what the last sign-in did to the computer's own login is still said.
    const replaced = login === "on" && (!this.step || this.step.add && this.step.state === "failed") ? this.d.added?.already() : null;
    if (replaced) { this.step = step("already", { add: true, login: replaced }); this.doneAt = this.now(); this.d.api.forget?.(); }
    const old = cacheAge(this.now(), this.doneAt) >= DONE_MS, ended = !!this.step && this.step.state !== "starting" && this.step.state !== "code";
    if (ended && (this.step!.add || this.step!.state === "done") && (login !== "on" || old)) this.step = null;
    const left = this.until - this.now();
    const now = this.step?.state === "code" ? { ...this.step, minutes: Math.max(1, Math.ceil(left / 60_000)) } : this.step;
    const added = this.d.added, mine = added?.list().filter(a => !this.removing.has(a)) ?? [];
    if (!this.busy && !this.trying && cacheAge(this.now(), this.triedAt) >= RETRY_MS && added?.owed()) void this.finish();
    // A sign-in or removal still to finish that nothing on the page says: it keeps reading, which is what tries again.
    const unsaid = !!added?.owed() && added.command() === null && !/^(starting|code|failed)$/.test(this.step?.state ?? "");
    return { login, looking: login === null || this.checking !== null || this.busy > 0 && this.step?.state !== "code" || unsaid, computer: this.d.computer?.() ?? null, keyring: (this.d.keyring ?? (() => hasKeyring(this.env)))(), accounts: login === "on" || login === "refused" || login === "no-token" ? this.names : [],
      added: mine.map(a => ({ login: a, lost: this.lost.has(a), both: this.names.includes(a), why: this.kept.get(a) ?? null })), canAdd: login === "on" ? this.canAdd : null, putBack: added?.command() ?? null, step: now };
  }
  /** Check again: asks gh and GitHub now; the answer says `looking` until they said. */
  check(): GithubSignInView {
    const run = this.checking = this.d.setup.check().then(() => this.login(true)).then(() => undefined, () => undefined)
      .finally(() => { if (this.checking === run) this.checking = null; });
    return this.view();
  }
  /** Sign in: starts gh, unless a login works, gh can't, or one is under way. Also when gh gives no login: it may have deleted one that ended, which looks the same as a locked keyring. The code, or why there is none, comes in a later view. */
  start(): GithubSignInView { return this.press(false); }
  /** Add another: the same sign-in, in a gh folder of Follow-up's own, so the computer's gh keeps its accounts. */
  add(): GithubSignInView { return this.press(true); }
  /** Removes an account only Follow-up uses: gone from the page now; back with the reason when gh couldn't sign it out. */
  remove(login: string): GithubSignInView {
    const { added } = this.d;
    if (added?.list().includes(login) && !this.removing.has(login)) {
      this.removing.add(login); this.kept.delete(login);
      this.work(added.remove(login).then(() => this.changed(), (error: unknown) => { this.kept.set(login, why(error) ?? ""); }).finally(() => this.removing.delete(login)));
    }
    return this.view();
  }
  /** Tries again to finish what is still owed: the computer's gh back to its own account, a folder left half way. */
  restore(): GithubSignInView { this.work(this.finish()); return this.view(); }
  private finish(): Promise<void> { return this.trying ??= this.tryAgain().finally(() => { this.trying = null; this.triedAt = this.now(); }); }
  private async tryAgain(): Promise<void> {
    if (!await this.d.added?.restore().catch(() => false)) return;
    // A sign-in that had ended with no answer from gh is an account after all.
    if (this.step?.add && this.step.state === "failed") this.step = null;
    this.changed();
  }
  private work(done: Promise<unknown>): void { this.busy++; const end = () => { this.busy--; }; void done.then(end, end); }
  private changed(): void { this.d.api.forget?.(); this.lost.clear(); this.looked = null; this.d.onSignedIn?.(); }
  private press(add: boolean): GithubSignInView {
    if (!this.child && this.step?.state !== "starting") {
      const turn = ++this.turn; this.step = step("starting", { add });
      const begun = (add ? this.beginAdd(turn) : this.begin(turn)).catch((error: unknown) => { if (turn === this.turn) this.doneAt = this.now(), this.step = step("failed", { add, why: why(error) }); });
      if (add) this.work(begun);
    }
    return this.view();
  }
  private async begin(turn: number): Promise<void> {
    // Before the look at the login, so nothing slow comes between that and gh's start: a sign-in made in a terminal meanwhile is seen.
    const flags = await this.d.added?.noClipboard() ?? [];
    await this.d.setup.check();
    const login = await this.login(true), bin = this.d.setup.binary();
    if (turn !== this.turn) return; // cancelled meanwhile
    if (!bin || login !== "signed-out" && login !== "refused" && login !== "no-token") { this.step = null; return; }
    // The environment gh's reads run in (server/github-api.ts), so the login lands where they look.
    this.signIn(bin, ghEnv(this.env), null, flags);
  }
  private async beginAdd(turn: number): Promise<void> {
    const login = await this.login(true), bin = this.d.setup.binary();
    if (turn !== this.turn) return; // cancelled meanwhile
    if (!bin || !this.d.added || login !== "on") { this.step = null; return; }
    const flags = await this.d.added.noClipboard(), opened = await this.d.added.open();
    if (typeof opened === "string") { if (turn === this.turn) { this.step = step(opened, { add: true }); this.doneAt = this.now(); } return; }
    if (turn !== this.turn) { await opened.close(() => false); return; }
    this.signIn(bin, opened.env, opened, flags);
  }
  /** Runs gh's sign-in in `login`'s environment. No --git-protocol: gh then leaves git's settings alone. */
  private signIn(bin: string, login: NodeJS.ProcessEnv, opened: Opened | null, flags: string[]): void {
    const env = { ...login, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, add = !!opened;
    const run = this.d.start ?? ((b, args, e) => spawn(b, args, { env: e, stdio: ["ignore", "pipe", "pipe"] }));
    const hosts = () => this.d.setup.hosts?.() ?? "", had = hosts();
    const child = this.child = run(bin, ["auth", "login", "--hostname", this.d.host ?? "github.com", "--web", ...flags], env);
    // gh read its list of accounts just now and writes all of it back at the end, over a sign-in made in a terminal
    // meanwhile. So once the list changed ours stops, unless GitHub has said yes: then the change can be its own, and it
    // must not be stopped halfway through writing. gh says so before it writes, so what it said is read first.
    let moved = false;
    const watch = opened ? undefined : setInterval(() => {
      if (hosts() === had) return;
      clearInterval(watch); setTimeout(() => { if (!yes && !ended) { moved = true; child.kill(); } }, HEAR_MS).unref();
    }, HOSTS_MS); watch?.unref();
    let said = "", yes = false, ended = false, timer = setTimeout(() => child.kill(), CODE_WAIT_MS); timer.unref();
    const hear = (chunk: unknown) => {
      said = (said + String(chunk)).slice(-8_192);
      if (!yes && /Authentication complete/.test(said)) { yes = true; clearInterval(watch); }
      const code = this.child === child && this.step?.state === "starting" ? GH_CODE.exec(said)?.[1] : null;
      if (!code) return;
      this.until = this.now() + GITHUB_CODE_MS; this.step = step("code", { code, add });
      clearTimeout(timer); timer = setTimeout(() => child.kill(), GITHUB_CODE_MS + GRACE_MS); timer.unref();
    };
    child.stdout?.on("data", hear); child.stderr?.on("data", hear);
    let ends = () => {}; if (opened) this.work(new Promise<void>(done => { ends = done; }));
    const end = async (how: GithubStep) => {
      ended = true; clearTimeout(timer); clearInterval(watch);
      if (moved) how = step("done");
      const dropped = () => this.child !== child; // cancelled: the page has moved on
      if (opened) {
        // The worker stopping leaves it to the next start (GithubAccounts.restore), which has the time.
        if (this.stopped) return;
        const yes = how.state === "done";
        const kept = await opened.close(() => yes && !dropped()).catch((error: unknown) => { how = step("failed", { why: why(error) }); return null; });
        if (dropped() && kept?.login) {
          // Cancelled too late: the computer has the account and its login may be the new one, or the account is added. The page says so.
          if (kept.already && !this.step) { this.step = step("already", { add: true, login: kept.login }); this.doneAt = this.now(); }
          this.changed(); return;
        }
        if (how.state === "done") how = kept?.login ? step(kept.already ? "already" : "done", { login: kept.login }) : step("failed");
        how.add = true;
      }
      if (dropped()) return;
      if (how.state === "already") this.d.api.forget?.();
      if (how.state === "done") {
        this.d.api.forget?.();
        await this.d.setup.check().catch(() => undefined);
        await this.login(true); this.doneAt = this.now();
        if (dropped()) return;
        // Stopped for a change that signed nobody in.
        if (moved && this.known !== "on") how = step("failed", { why: "its list of accounts changed while the code waited." });
      }
      this.child = null; this.step = how; this.doneAt = this.now();
      if (how.state === "done") this.d.onSignedIn?.();
    };
    child.on("error", error => void end(step("failed", { why: ghWhy(error.message) })).finally(ends));
    child.on("close", code => void end(code === 0 ? step("done", { login: /Logged in as (\S+)/.exec(said)?.[1] ?? null })
      : this.step?.state === "code" && this.now() >= this.until ? step("expired") : ghEnded(said)).finally(ends));
  }
  /** Cancel: stops gh and forgets the code. */
  cancel(): GithubSignInView { this.end(); return this.view(); }
  stop(): void { this.stopped = true; this.end(); }
  private stopped = false;
  private end(): void { this.turn++; const child = this.child; this.child = null; this.step = null; child?.kill(); }
}
