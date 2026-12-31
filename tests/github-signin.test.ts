// Signing in to GitHub from Settings (docs/prs.md#signing-in-from-settings): gh's own sign-in, started by a person's
// press. gh is a stand-in that says what gh 2.100.0 says, and once the real gh, in a temporary folder, against an
// invented GitHub. No account, code or token here exists, and this computer's own login is never read.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DEAD_BUS, GithubAuthError, ghAccountToken, ghTokens, hasKeyring, httpApi } from "../server/github-api";
import { Github } from "../server/github";
import { GithubSetup, loginEnded, type SetupState } from "../server/github-setup";
import { ghWhy } from "../server/github-accounts";
import { DONE_MS, GithubSignIn, LOOK_AGAIN_MS, ghEnded } from "../server/github-signin";
import { ONE_HOST_RPCS } from "../shared/assistant-host";
import { GITHUB_CODE_MS, githubSignInSchema } from "../shared/github-signin";
import { pr } from "./fixtures";
import { HOST, ghFrom, ghLab, noLab } from "./support/gh-lab";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const CODE = "ACME-1234", TOKEN = "gho_inventedinventedinvented0000";
const FIRST = `! First copy your one-time code: ${CODE}\nOpen this URL to continue in your web browser: https://github.com/login/device\n`;
const OFF: SetupState = { on: false, off: "signed-out" }, ON: SetupState = { on: true, explicit: false };

/** `works`: the accounts GitHub accepts ("" is gh's active one); `silent`: those gh gives no token for; `net: false`: GitHub can't be reached. */
function rig(o: { state?: SetupState; works?: string[]; silent?: string[]; accounts?: string[]; net?: boolean; env?: NodeJS.ProcessEnv; computer?: string; keyring?: boolean } = {}) {
  const r = { state: o.state ?? OFF, works: o.works ?? [], net: o.net ?? true, now: 1_700_000_000_000, asked: 0, forgotten: 0, on: 0, hosts: "1", runs: [] as { bin: string; args: string[]; env: NodeJS.ProcessEnv; say(text: string): void; end(code: number): void; killed: boolean }[] };
  const signIn = new GithubSignIn({
    setup: { current: async () => r.state, check: async () => r.state, binary: () => "/fake/gh", hosts: () => r.hosts },
    api: { accounts: async () => o.accounts ?? [], forget: () => { r.forgotten++; }, restAs: async account => { r.asked++; if (!r.net) throw new Error("fetch failed"); if (o.silent?.includes(account ?? "")) throw new GithubAuthError("No GitHub token", true); if (!r.works.includes(account ?? "")) throw new GithubAuthError("GitHub refused the token (HTTP 401)"); return {}; } },
    computer: () => o.computer ?? null, onSignedIn: () => { r.on++; }, env: o.env ?? { PATH: "/fake" }, now: () => r.now, keyring: () => o.keyring ?? true,
    start: (bin, args, env) => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { run.killed = true; child.emit("close", null); } });
      const run = { bin, args, env, killed: false, say: (text: string) => void child.stderr.write(text), end: (code: number) => void child.emit("close", code) };
      r.runs.push(run); return child;
    },
  });
  /** Presses Sign in and has gh say its code. */
  const started = async () => { const n = r.runs.length; signIn.start(); await until(() => r.runs.length > n, "gh started"); return r.runs.at(-1)!; };
  const press = async () => { (await started()).say(FIRST); return ended("code"); };
  /** The view once gh and GitHub answered: every call itself answers at once with what was known. */
  const known = async (action: "view" | "check" = "view") => { signIn[action](); await until(() => !signIn.view().looking, "the look ended"); return signIn.view(); };
  /** A press that starts nothing: the step comes and goes. */
  const refusedPress = async () => { assert.equal(signIn.start().step!.state, "starting"); await until(() => signIn.view().step === null, "nothing to sign in to"); return signIn.view(); };
  const ended = async (state: string) => { await until(() => signIn.view().step?.state === state, state); return signIn.view(); };
  return Object.assign(r, { signIn, started, press, ended, known, refusedPress });
}

test("github sign-in: nothing runs before the press; then gh's own sign-in, its code, and a tick when GitHub answers", async () => {
  const r = rig({ env: { PATH: "/fake", GH_CONFIG_DIR: "/fake/config" }, computer: "dev-box" });
  for (let i = 0; i < 3; i++) await r.known();
  const looked = await r.known("check");
  assert.deepEqual([r.runs.length, looked.login, looked.step], [0, "signed-out", null]);
  const up = githubSignInSchema.parse(await r.press());
  assert.deepEqual(up, { login: "signed-out", looking: false, computer: "dev-box", accounts: [], keyring: true, added: [], canAdd: null, putBack: null, step: { state: "code", add: false, code: CODE, minutes: 15, login: null, why: null } });
  const [run] = r.runs;
  // No scopes and no --git-protocol: gh asks for the least it takes, and leaves git's settings alone.
  assert.deepEqual([run!.bin, run!.args], ["/fake/gh", ["auth", "login", "--hostname", "github.com", "--web"]]);
  assert.deepEqual([run!.env.GH_CONFIG_DIR, run!.env.GH_TOKEN], ["/fake/config", undefined]);
  r.signIn.start(); r.signIn.start(); await r.known("check");
  assert.equal(r.runs.length, 1, "one sign-in at a time");
  r.now += 4 * 60_000;
  assert.equal(r.signIn.view().step!.minutes, 11);
  r.state = ON; r.works = [""];
  run!.say("✓ Authentication complete.\n✓ Logged in as alice\n"); run!.end(0);
  const done = await r.ended("done");
  assert.deepEqual([done.login, done.step!.login, done.step!.code, r.forgotten, r.on], ["on", "alice", null, 1, 1]);
  r.state = OFF;
  const since = await r.known("check");
  assert.deepEqual([since.step, since.login], [null, "signed-out"], "signed out since: no tick");
  r.state = ON; r.now += DONE_MS;
  r.signIn.view(); assert.equal(r.signIn.view().step, null, "the tick goes away");
});

test("github sign-in: a login that works is never touched, whichever account it is, and no answer is not a refusal", async () => {
  const cases: [string, Parameters<typeof rig>[0], string][] = [
    ["the active account works", { state: ON, works: [""] }, "on"],
    ["only another account works", { state: ON, works: ["bob"], accounts: ["alice", "bob"] }, "on"],
    ["GitHub can't be reached", { state: ON, net: false }, "on"],
    ["gh gives no token for the active account, and another one works", { state: ON, works: ["bob"], silent: [""], accounts: ["alice", "bob"] }, "on"],
    ["a GH_TOKEN that GitHub refuses", { state: { on: true, explicit: true } }, "variable"],
    ["no gh", { state: { on: false, off: "missing" } }, "missing"],
  ];
  for (const [name, given, login] of cases) {
    const r = rig(given);
    assert.deepEqual([(await r.refusedPress()).login, r.runs.length], [login, 0], name);
  }
});

test("github sign-in: a login gh doesn't hand over can be made again, and the page knows which account it was", async () => {
  for (const given of [{ state: ON, silent: [""], accounts: ["alice"] }, { state: ON, silent: ["bob"], accounts: ["alice", "bob"] }]) {
    const r = rig(given), seen = await r.known();
    assert.deepEqual([seen.login, seen.accounts, r.runs.length], ["no-token", given.accounts, 0], "nothing by itself");
    assert.deepEqual([(await r.press()).step!.code, r.signIn.view().accounts], [CODE, given.accounts]);
    r.works = [""]; given.silent.length = 0; r.runs[0]!.say("✓ Authentication complete.\n✓ Logged in as alice\n"); r.runs[0]!.end(0);
    assert.equal((await r.ended("done")).login, "on");
  }
});

test("github sign-in: once gh said a login ended the page says it, and another account that works still counts", async () => {
  // gh's words from 2.108, once; after them it only says there is none.
  const env = { PATH: "", HOME: "/fake/home", FOLLOW_UP_GH_BIN: "/fake/gh" }, hosts = "github.com:\n    users:\n        alice:\n        bob:\n    user: alice\n";
  for (const bob of [false, true]) {
    let said = 0;
    const run = async (_bin: string, args: string[]) => {
      if (bob && args.includes("bob")) return TOKEN;
      throw Object.assign(new Error("Command failed: gh auth token"), { code: 1, stderr: said++ ? "no oauth token found for github.com\n" : "the token for github.com has expired; please run 'gh auth login' to re-authenticate\n" });
    };
    const setup = new GithubSetup({ env, run, read: path => path.endsWith("hosts.yml") ? hosts : "", stat: path => path === "/fake/gh" || path.endsWith("hosts.yml") ? { mtimeMs: 1, size: 1, isFile: true } : null });
    const api = httpApi({ setup, env, tokens: ghTokens(env, run), accountToken: ghAccountToken(env, run), log: () => {}, status: async () => "account alice\naccount bob\n", request: async () => new Response(JSON.stringify({ login: "bob" }), { status: 200 }) });
    const signIn = new GithubSignIn({ setup, api, env });
    signIn.view(); await until(() => !signIn.view().looking, "the look ended");
    assert.deepEqual([signIn.view().login, signIn.view().accounts], [bob ? "on" : "refused", ["alice", "bob"]]);
  }
});

test("github sign-in: only gh's own sentence says that a login ended, never another thing that expired", () => {
  const failed = (stderr: string) => Object.assign(new Error(`Command failed: gh auth token\n${stderr}`), { stderr });
  for (const said of ["the token for github.com has expired; please run 'gh auth login' to re-authenticate", "the token for github.com has expired for account alice; please run 'gh auth login' to re-authenticate"])
    assert.deepEqual([loginEnded(failed(said)), loginEnded(new Error(`Command failed: gh auth token\n${said}`))], [true, true], said);
  for (const said of ["no oauth token found for github.com", "tls: failed to verify certificate: x509: certificate has expired or is not yet valid: current time 2031-01-01T00:00:00Z is after 2030-01-01T00:00:00Z",
    "Could not refresh the token of account alice on github.com: x509: certificate has expired or is not yet valid. The token has expired or is about to expire, so requests may fail until a refresh succeeds.",
    "Skipped refreshing the token of account alice on github.com because gh's state directory is not writable. The token has expired or is about to expire."]) assert.equal(loginEnded(failed(said)), false, said);
});

test("github sign-in: a login not handed over says whether Paseo can reach the computer's keyring at all", async () => {
  const bus = "unix:path=/fake/bus";
  for (const [env, platform, reach] of [[{ DBUS_SESSION_BUS_ADDRESS: bus }, "linux", true], [{}, "linux", false], [{ DBUS_SESSION_BUS_ADDRESS: "" }, "linux", false],
    [{ DBUS_SESSION_BUS_ADDRESS: "disabled:" }, "linux", false], [{ DBUS_SESSION_BUS_ADDRESS: DEAD_BUS }, "linux", false], [{}, "darwin", true], [{}, "win32", true]] as const)
    assert.equal(hasKeyring(env, platform), reach, `${platform} ${JSON.stringify(env)}`);
  for (const keyring of [true, false]) {
    const view = await rig({ state: ON, silent: [""], accounts: ["alice"], keyring }).known();
    assert.deepEqual([view.login, view.keyring], ["no-token", keyring]);
  }
  const { keyring: _, ...older } = rig().signIn.view();
  assert.equal(githubSignInSchema.parse(older).keyring, true, "a worker that doesn't say");
});

test("github sign-in: a gh that stops answering is not a refusal; signed out and refused are still told apart", async () => {
  // gh, its setup and the reads as the worker wires them. gh's three answers: a token, none (signed out), and killed at
  // its time limit (a locked keyring).
  let gh: "token" | "none" | "stuck" = "token", status = 200, now = 1_700_000_000_000, started = 0, hosts = "", own: string[] | null = ["alice", "carol"];
  const env = { PATH: "", HOME: "/fake/home", FOLLOW_UP_GH_BIN: "/fake/gh" };
  const run = async () => { if (gh === "token") return TOKEN; throw Object.assign(new Error("gh stopped"), gh === "stuck" ? { killed: true, signal: "SIGTERM" } : { code: 1 }); };
  const setup = new GithubSetup({ env, now: () => now, run, read: path => path.endsWith("hosts.yml") ? hosts : "", stat: path => path === "/fake/gh" || path.endsWith("hosts.yml") ? { mtimeMs: 1, size: path === "/fake/gh" ? 1 : hosts.length, isFile: true } : null });
  const api = httpApi({ setup, env, now: () => now, tokens: ghTokens(env, run), accountToken: ghAccountToken(env, run), status: async () => "account alice\n",
    request: async () => new Response(JSON.stringify({ login: "alice" }), { status, headers: { "content-type": "application/json" } }) });
  const added = { list: () => ["carol"], own: async () => own, can: async () => "ok" as const, gone: async () => false, command: () => null, open: async () => "no-token" as const, remove: async () => {}, owed: () => false, restore: async () => false, already: () => null, noClipboard: async () => [] };
  const signIn = new GithubSignIn({ setup, api, added, env, now: () => now, start: () => { started++; throw new Error("gh didn't start"); } });
  /** Whether the page says the computer has the added account too: only while its accounts are known. */
  const carol = () => signIn.view().added[0]!.both;
  /** The page opened later: the token the reads kept and the last look have both run out. */
  const later = async (login: string, as = gh) => { const then = gh; gh = as; now += 60 * 60_000; api.forget?.(); await until(() => signIn.view().login === login, login); gh = then; };
  status = 401; await later("refused");
  status = 200; gh = "stuck"; await later("no-token");
  assert.equal(started, 0, "nothing by itself");
  assert.equal(carol(), true, "the computer has carol too");
  // Gone at once without the session bus: the same words from gh as signed out, but its file still names the account.
  gh = "none"; own = null; hosts = "github.com:\n    users:\n        alice:\n    user: alice\n"; await later("on", "token"); await later("no-token");
  assert.equal(carol(), true, "a login out of reach is not a sign-out: the computer's accounts aren't forgotten");
  assert.equal(started, 0);
  signIn.start(); await until(() => signIn.view().step?.state === "failed", "gh was started"); assert.equal(started, 1, "it may be gone for good: a press signs in");
  signIn.cancel();
  hosts = "{}\n"; await later("signed-out");
  assert.equal(carol(), false, "signed out: they are");
});

test("github sign-in: every login refused is said and can be signed in again; GitHub is asked once a minute at most", async () => {
  const r = rig({ state: ON, accounts: ["alice", "bob"] });
  assert.equal((await r.known()).login, "refused");
  const asked = r.asked;
  await r.known(); await r.known();
  assert.equal(r.asked, asked);
  r.now += LOOK_AGAIN_MS; r.signIn.view();
  await until(() => r.asked > asked, "GitHub asked again");
  assert.equal((await r.press()).step!.code, CODE);
});

test("github sign-in: how it ends is said in plain words, with a new try after each", async () => {
  const r = rig();
  const ends: [string, string, number][] = [["denied", "error: access_denied\n", 0], ["offline", "", 0], ["failed", "unknown flag: --web\n", 0]];
  for (const [state, said] of ends) {
    if (state === "offline") { const run = await r.started(); run.say("error connecting to github.com\n"); run.end(1); await r.ended("offline"); continue; }
    await r.press(); r.runs.at(-1)!.say(said); r.runs.at(-1)!.end(1);
    assert.equal((await r.ended(state)).step!.code, null);
  }
  assert.equal(r.signIn.view().step!.why, "unknown flag: --web");
  await r.press(); r.now += GITHUB_CODE_MS; r.runs.at(-1)!.say("failed to authenticate via web browser: context deadline exceeded\n"); r.runs.at(-1)!.end(1);
  assert.equal((await r.ended("expired")).step!.code, null);
  assert.equal(r.on, 0);
});

test("github sign-in: gh's words never carry a code or a token", () => {
  assert.equal(ghWhy(`${FIRST}could not store ${TOKEN} for ${CODE}\n`), "could not store … for …");
  assert.equal(ghWhy(FIRST), null);
  assert.ok(!JSON.stringify(ghEnded(`${FIRST}x ${TOKEN}`)).includes(TOKEN));
});

test("github sign-in: Cancel stops gh and forgets the code, also while the code is on its way", async () => {
  const r = rig();
  await r.press();
  assert.deepEqual([r.signIn.cancel().step, r.runs[0]!.killed], [null, true]);
  await r.started();
  assert.deepEqual([r.signIn.cancel().step, r.runs[1]!.killed], [null, true]);
  r.signIn.start(); r.signIn.cancel();
  assert.equal((await r.press()).step!.code, CODE, "a new press right after Cancel works");
  assert.equal(r.runs.length, 3, "cancelled before gh started: that one never does");
  r.signIn.stop();
  assert.equal(r.runs.at(-1)!.killed, true, "the worker stops: gh goes with it");
});

test("github sign-in: signing in to gh in a terminal while the code waits stops ours, which would write over it", async () => {
  // gh reads its list of accounts when it starts and writes all of it back at the end.
  const r = rig(); await r.press();
  r.hosts = "2"; r.state = ON; r.works = [""];
  const done = await r.ended("done");
  assert.deepEqual([r.runs[0]!.killed, done.login, done.step!.code, r.on], [true, "on", null, 1], "the terminal's login is what there is");
  // Another change, which signs nobody in: said, and Try again works.
  const s = rig(); await s.press(); s.hosts = "2";
  assert.match((await s.ended("failed")).step!.why!, /accounts changed/); assert.equal(s.runs[0]!.killed, true);
  assert.equal((await s.press()).step!.code, CODE);
  // Once GitHub said yes the change can be gh's own, and it is never stopped while it writes: also when the worker was
  // busy and sees the change before it reads what gh said.
  let looks = 0; const own = s.runs[1]!; Object.defineProperty(s, "hosts", { get: () => { if (++looks === 1) queueMicrotask(() => own.say("\u2713 Authentication complete.\n")); return "3"; } });
  await until(() => looks > 0, "the change seen"); const from = Date.now(); await until(() => Date.now() - from > 600, "time enough to stop it");
  assert.equal(own.killed, false); s.state = ON; s.works = [""]; own.say("\u2713 Logged in as alice\n"); own.end(0);
  assert.equal((await s.ended("done")).step!.login, "alice");
});

test("github sign-in: every press and read answers at once while gh and GitHub hang", async () => {
  const never = new Promise<never>(() => undefined);
  const signIn = new GithubSignIn({ setup: { current: () => never, check: () => never, binary: () => "/fake/gh" }, api: { accounts: () => never, restAs: () => never }, env: {} });
  for (const action of ["view", "check", "start"] as const) { const v = githubSignInSchema.parse(signIn[action]()); assert.deepEqual([v.login, v.looking, v.step?.state], [null, true, action === "start" ? "starting" : undefined]); }
  assert.equal(signIn.cancel().step, null);
});

test("github sign-in: the real gh signs in again over a refused login; its other account, git's settings and our answers stay clean", { skip: existsSync("/usr/bin/gh") ? false : "no gh here", timeout: 60_000 }, async t => {
  const root = await tempDir(t as never, "github-signin-"), home = join(root, "home"), config = join(root, "gh");
  await mkdir(home); await mkdir(config);
  // github.localhost is gh's own host for tests, spoken to over plain HTTP: every request goes to the server below.
  await writeFile(join(config, "hosts.yml"), "github.localhost:\n    users:\n        alice:\n            oauth_token: invented-old-a\n        bob:\n            oauth_token: invented-old-b\n    oauth_token: invented-old-b\n    user: bob\n");
  let allowed = false; const hosts = new Set<string>(), asked: string[] = [];
  const server = createServer((req, res) => {
    let body = ""; req.on("data", c => { body += c; });
    req.on("end", () => {
      const url = new URL(req.url!, "http://api"); hosts.add(url.hostname);
      const json = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json", "x-oauth-scopes": "repo, read:org, gist" }).end(JSON.stringify(value));
      if (url.pathname === "/login/device/code") { asked.push(new URLSearchParams(body).get("scope")!); return json({ device_code: "device-invented", user_code: CODE, verification_uri: "http://github.localhost/login/device", expires_in: 15 * 60, interval: 1 }); }
      if (url.pathname === "/login/oauth/access_token") return json(allowed ? { access_token: TOKEN, token_type: "bearer", scope: "repo,read:org,gist" } : { error: "authorization_pending" });
      if (!String(req.headers.authorization).endsWith(TOKEN)) return json({ message: "Bad credentials" }, 401);
      json(url.pathname.endsWith("graphql") ? { data: { viewer: { login: "alice" } } } : { login: "alice" });
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { PATH: "/usr/bin:/bin", HOME: home, GH_CONFIG_DIR: config, HTTP_PROXY: base, HTTPS_PROXY: "http://127.0.0.1:9", FOLLOW_UP_GH_BIN: "/usr/bin/gh" };
  const setup = new GithubSetup({ env }), logs: string[] = [];
  const api = httpApi({ setup, base, env, tokens: ghTokens(env), accountToken: ghAccountToken(env), status: async () => "account alice\naccount bob\n", log: line => logs.push(line) });
  let on = 0;
  const signIn = new GithubSignIn({ setup, api, env, host: "github.localhost", onSignedIn: () => { on++; } });
  t.after(() => signIn.stop());
  await until(() => signIn.view().login === "refused", "the refused login noticed", 30_000);
  signIn.start(); await until(() => signIn.view().step?.state === "code", "gh's code", 30_000);
  const up = signIn.view();
  // The scopes needed are asked for; gh adds its own as it likes (from 2.108 on offline_access, for a login that expires).
  assert.deepEqual([up.step!.state, up.step!.code, asked.length], ["code", CODE, 1]);
  assert.deepEqual(["repo", "read:org", "gist"].filter(s => !asked[0]!.split(" ").includes(s)), [], "every scope needed is asked for");
  // Someone signs in as carol in a terminal meanwhile: gh would write its own older list over that.
  await writeFile(join(config, "hosts.yml"), (await readFile(join(config, "hosts.yml"), "utf8")).replace("        bob:", "        carol:\n            oauth_token: invented-old-c\n        bob:"));
  await until(() => signIn.view().step?.state === "failed", "ours stopped", 30_000);
  signIn.start(); await until(() => signIn.view().step?.state === "code", "a new code", 30_000);
  allowed = true;
  await until(() => signIn.view().step?.state === "done", "gh signed in", 30_000);
  const done = signIn.view();
  assert.deepEqual([done.login, done.step!.login, on], ["on", "alice", 1]);
  assert.deepEqual(await api.restAs(null, "user"), { login: "alice" }, "reads use the new login at once");
  const kept = await readFile(join(config, "hosts.yml"), "utf8");
  assert.match(kept, /invented-old-b/, "the other account's login stays"); assert.match(kept, /invented-old-c/, "and the one from the terminal");
  assert.doesNotMatch(kept, /git_protocol/);
  assert.ok(!(await readdir(home)).includes(".gitconfig"), "git's settings are left alone");
  assert.deepEqual([...hosts].filter(h => !/localhost$|^127\.0\.0\.1$|^api$/.test(h)), [], "nothing went to the real GitHub");
  assert.ok(![JSON.stringify([up, done]), ...logs].some(s => s.includes(TOKEN)) && !logs.join().includes(CODE), "no token in an answer or a log, no code in a log");
});

test("github sign-in: a PR the old login couldn't read is read at the next look, not when its wait ends", async () => {
  let refused = true, asked = 0, now = 1_700_000_000_000;
  const refuse = async () => { asked++; if (refused) throw new GithubAuthError("GitHub refused the token (HTTP 401)"); return { data: {} }; };
  const github = new Github(undefined, undefined, undefined, { graphql: refuse, rest: async () => [] }, () => now);
  const one = [pr({ key: "acme/app#1", repo: "acme/app", number: 1, snapshot: null })], look = () => github.observe(one, { background: true });
  for (let i = 0; i < 6; i++) { await look(); now += 5 * 60_000; }
  await look(); now += 60_000;
  const before = asked; await look();
  assert.equal(asked, before, "it rests after failing again and again");
  refused = false; github.signedIn(); await look();
  assert.ok(asked > before, "read right after the sign-in");
});

test("github sign-in: its render script refuses a run of two scenes when one needs Paseo started its own way", async () => {
  const { default: scene } = await import(join(import.meta.dirname, "../scripts/shots/github-signin.mjs")) as { default: { init(kit: object): void } };
  const init = (...only: string[]) => () => scene.init({ only, fail: (why: string) => { throw new Error(why); } });
  for (const own of ["variable", "locked", "no-keyring"].map(n => `github-signin-${n}`)) {
    assert.doesNotThrow(init(own, "home"));
    for (const other of ["github-signin", "github-add-account", "github-signin-locked", "github-signin-variable"]) if (other !== own) assert.throws(init(own, other), /one at a time/, `${own} and ${other}`);
  }
  assert.doesNotThrow(init("github-signin", "home"));
});

test("github sign-in: only a person's page reaches it, and the code is drawn from the worker's answer alone", async () => {
  const read = (path: string) => readFile(join(import.meta.dirname, "..", path), "utf8");
  assert.match(await read("server/agent-parity.ts"), /"follow\.github-signin": \{ exempt: /);
  assert.ok(!ONE_HOST_RPCS.has("follow.github-signin"), "each computer signs in itself, never the Assistant's host for another");
  const src = await read("client/github-signin.tsx");
  assert.equal([...src.matchAll(/act\.mutate\("start"\)/g)].length, 1, "Sign in and Try again are the only way it starts");
  assert.doesNotMatch(src, /useEffect/, "nothing starts by itself");
  assert.doesNotMatch(await read("server/github-signin.ts"), /console\.|log\(/, "nothing gh says is logged");
});

const [major, minor] = "2.108".split(".").map(Number) as [number, number], expires = !noLab && ghFrom(major, minor);
test("github sign-in: the real gh deletes a login GitHub won't renew; the page then signs in again, also in a worker that never heard why", { skip: noLab || (expires ? false : "a gh whose logins don't expire"), timeout: 60_000 }, async t => {
  for (const heard of [true, false]) {
    const lab = await ghLab(t); lab.github.lives = 1; await lab.signIn("alice"); lab.github.tokens.clear(); lab.github.renews.clear();
    if (!heard) await lab.gh("auth", "token", "--hostname", HOST); // a terminal heard it first
    // Follow-up looks for github.com in gh's file; the lab's GitHub has another name there.
    const env = lab.env as NodeJS.ProcessEnv, setup = new GithubSetup({ env, read: path => { try { return readFileSync(path, "utf8").replaceAll(HOST, "github.com"); } catch { return ""; } } });
    const api = httpApi({ setup, base: lab.base, env, tokens: ghTokens(env), accountToken: ghAccountToken(env), status: async () => "account alice\n", log: () => {} });
    const signIn = new GithubSignIn({ setup, api, env, host: HOST }); t.after(() => signIn.stop());
    signIn.view(); await until(() => !signIn.view().looking, "the look ended", 30_000);
    assert.deepEqual([signIn.view().login, signIn.view().accounts], [heard ? "refused" : "no-token", ["alice"]]);
    signIn.start(); await until(() => signIn.view().step?.state === "code", "the code", 30_000);
    lab.github.lives = 8 * 3600; lab.github.as = "alice"; await until(() => signIn.view().step?.state === "done", "signed in", 30_000);
    assert.deepEqual([signIn.view().login, await api.restAs("alice", "user")], ["on", { login: "alice" }]);
  }
});
