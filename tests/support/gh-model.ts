// gh as gh 2.100 keeps its logins, in one process: each folder's list in its own file, one keyring for all of them with
// one more entry ("") for the active account. Any command can say no, give no answer, or be where the worker stops.
// Real gh does the same in github-add-account.test.ts (gh-lab.ts); here every step can be stopped. Made-up accounts only.
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { GithubAuthError } from "../../server/github-api";
import { GithubAccounts } from "../../server/github-accounts";
import { GithubSignIn } from "../../server/github-signin";
import { tempDir } from "./store-temp-dir";
import { until } from "./until";

/** `no`: gh exits 1 for a reason of its own; `mute`: no answer; `before`, `after`: the worker stops right before or after gh did it. */
export type Trouble = "no" | "mute" | "before" | "after";
/** `oauth_token`: the logins gh keeps in the file itself, where there is no keyring (`plain`). */
type Folder = { user: string | null; users: string[]; oauth_token?: Record<string, string> };

export async function ghModel(t: { after(fn: () => unknown): void }) {
  const root = await tempDir(t as never, "gh-model-"), computer = join(root, "computer"), dir = join(root, "follow-up");
  const ring = new Map<string, string>(), dead = new Set<string>(), runs: string[] = []; let made = 0;
  const m = { trouble: {} as Record<string, Trouble>, reached: false, locked: false, plain: false, version: "2.100.0", clock: 1_700_000_000_000 };
  const read = (folder: string): Folder => existsSync(join(folder, "hosts.yml")) ? JSON.parse(readFileSync(join(folder, "hosts.yml"), "utf8")) as Folder : { user: null, users: [] };
  const write = (folder: string, value: Folder) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "hosts.yml"), JSON.stringify(value)); };
  const activate = (folder: string, f: Folder, user: string | null) => { ring.delete(""); if (user && ring.has(user)) ring.set("", ring.get(user)!); write(folder, { ...f, user }); };
  const signIn = (folder: string, login: string) => { const f = read(folder), token = `token-${login}-${++made}`; if (!m.plain) ring.set(login, token); activate(folder, { ...f, users: [...new Set([...f.users, login])], ...(m.plain ? { oauth_token: { ...f.oauth_token, [login]: token } } : {}) }, login); };
  const act = (args: string[], folder: string): { code: number; out: string } => {
    const f = read(folder), user = args.includes("--user") ? args[args.indexOf("--user") + 1]! : null, no = (out: string) => ({ code: 1, out }), ok = (out = "") => ({ code: 0, out });
    switch (args.slice(0, 2).join(" ")) {
      case "--version": return ok(`gh version ${m.version} (2026-09-03)`);
      case "config get": return f.user ? ok(`${f.user}\n`) : no('could not find key "user"');
      case "auth status": return f.users.length ? ok(f.users.map(u => `  ✓ Logged in to github.com account ${u} (keyring)`).join("\n")) : no("You are not logged into any GitHub hosts.");
      case "auth token": { const secure = args.includes("--secure-storage"), token = !secure && f.oauth_token?.[user ?? f.user ?? "none"] || (m.locked || m.plain ? null : ring.get(secure ? "" : user ?? f.user ?? "none")); return token ? ok(token) : no("no oauth token found for github.com"); }
      case "auth switch": if (!f.users.includes(user!)) return no(`not logged in to github.com account ${user}`); activate(folder, f, user); return ok();
      case "auth logout": { if (!f.users.includes(user!)) return no("not logged in to github.com"); /* gh ignores a keyring it can't reach, and says it worked */ if (!m.locked) ring.delete(user!); const users = f.users.filter(u => u !== user); delete f.oauth_token?.[user!]; activate(folder, { ...f, users }, users[0] ?? null); return ok(); }
      default: throw new Error(`the model has no gh ${args.join(" ")}`);
    }
  };
  const run = async (_bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> => {
    const folder = env.GH_CONFIG_DIR!, name = `${folder === computer ? "computer" : "ours"} ${args.slice(0, 2).join(" ")}`, trouble = m.trouble[name];
    runs.push(`${folder === computer ? "computer" : "ours"} ${args.join(" ")}`);
    if (trouble) m.reached = true;
    if (trouble === "no") return { code: 1, out: "error: something odd" };
    if (trouble === "mute") return { code: null, out: "" };
    if (trouble === "before") return new Promise(() => undefined);
    const said = act(args, folder);
    return trouble === "after" ? new Promise(() => undefined) : said;
  };
  /** A worker, as after a start: what is on disk and in the keyring is what the last one left. */
  const worker = (over: { run?: typeof run } = {}) => {
    const env = { GH_CONFIG_DIR: computer }, accounts = new GithubAccounts({ dir, binary: () => "/fake/gh", env, run: over.run ?? run });
    let child: (EventEmitter & { folder: string; say(text: string): void }) | null = null;
    const works = async (login: string | null) => { const who = login ?? read(computer).user ?? "none", token = read(computer).oauth_token?.[who] ?? read(join(dir, "gh", who)).oauth_token?.[who] ?? ring.get(who); if (!token || login && m.locked) throw new GithubAuthError("no token", true); if (dead.has(token)) throw new GithubAuthError("GitHub refused the token (HTTP 401)"); return {}; };
    const look = async () => read(computer).user ? { on: true as const, explicit: false } : { on: false as const, off: "signed-out" as const };
    let forgotten = 0;
    const page = new GithubSignIn({
      setup: { current: look, check: look, binary: () => "/fake/gh" }, env, added: accounts, now: () => m.clock,
      api: { accounts: async () => [...new Set([...read(computer).users, ...accounts.list()])], restAs: works, forget: () => { forgotten++; } },
      start: (_bin, args, e) => { runs.push(`start ${args.join(" ")}`); const stderr = new PassThrough(), c = child = Object.assign(new EventEmitter(), { folder: e.GH_CONFIG_DIR!, stdout: null, stderr, say: (text: string) => void stderr.write(text), kill: () => { c.emit("close", null); } }); return c; },
    });
    t.after(() => page.stop());
    /** Nothing under way: the page has stopped reading, or reads only for what a later try has to finish. */
    const still = () => !page.view().looking || accounts.owed() && page["busy"] === 0 && page["checking"] === null && page["known"] !== null;
    const quiet = () => until(() => still() && !/^(code|starting)$/.test(page.view().step?.state ?? ""), "the page is up to date");
    const step = (state: string) => until(() => page.view().step?.state === state, `the step ${state}, not ${page.view().step?.state}`);
    /** Presses Add and has gh say its code; `yes` signs gh in as that account, and gh ends. */
    const code = async () => { child = null; page.add(); await until(() => child !== null, "gh started"); child!.say("! First copy your one-time code: ACME-1234\n"); await step("code"); };
    const yes = (login: string) => { signIn(child!.folder, login); };
    const ends = () => { child!.emit("close", 0); };
    return { accounts, page, /** How often what was read was forgotten. */ forgot: () => forgotten, quiet, step, code, yes, ends, add: async (login: string) => { await code(); yes(login); ends(); await quiet(); } };
  };
  /** Follow-up's folder: `.new` and `.old` without their random ends. */
  const disk = () => { try { return readdirSync(join(dir, "gh")).map(n => n.replace(/^(\.new|\.old)-.*/, "$1")).sort().join(" "); } catch { return ""; } };
  /** What must hold once everything is settled: nothing half way, the shared entry the computer's, and no login nobody lists. */
  const settled = () => {
    const ours = (() => { try { return readdirSync(join(dir, "gh")).filter(n => !n.startsWith(".") && n !== "put-back.json"); } catch { return []; } })(), own = read(computer);
    return { halfWay: /\.new|\.old|put-back/.test(disk()), shared: ring.get("") === ring.get(own.user!), stray: [...ring.keys()].filter(k => k && !own.users.includes(k) && !ours.includes(k)) };
  };
  signIn(computer, "alice");
  return Object.assign(m, { login: signIn, ring, dead, runs, dir, computer, read, write, signIn: (login: string) => signIn(computer, login), switchTo: (login: string) => activate(computer, read(computer), login), signOut: (login: string) => { act(["auth", "logout", "--user", login], computer); }, worker, disk, settled, run });
}
