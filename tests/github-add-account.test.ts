// Add another GitHub account for Follow-up alone (invariant 1404, docs/prs.md#another-account). The computer's own gh
// must answer the same before and after everything: shown with the real gh, on a keyring of its own (support/gh-lab.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GithubAuthError, ghAccountToken, ghTokens, httpApi, ownerOrder } from "../server/github-api";
import { ghWriteEnvironment } from "../server/github";
import { GithubAccounts } from "../server/github-accounts";
import { GithubSetup } from "../server/github-setup";
import { GithubSignIn } from "../server/github-signin";
import { githubSignInSchema } from "../shared/github-signin";
import { CODE, GH, HOST, ghFrom, ghLab, noLab } from "./support/gh-lab";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type Lab = Awaited<ReturnType<typeof ghLab>>;
const bin = () => GH, real = { skip: noLab, timeout: 90_000 };
const note = (dir: string) => existsSync(join(dir, "gh", "put-back.json"));
/** The worker's sign-in on a lab's computer. `onSwitch`: right before the computer's gh is put back. */
async function worker(t: { after(fn: () => unknown): void }, lab: Lab) {
  const setup = new GithubSetup({ env: lab.env }), accounts = new GithubAccounts({ dir: lab.dir, binary: bin, env: lab.env, host: HOST });
  const status = async () => (await lab.gh("auth", "status", "--hostname", HOST)).out, added = () => accounts, logs: string[] = [];
  // Plain `gh auth token` finds github.localhost by itself: it is the only host there is.
  const api = httpApi({ setup, base: lab.base, env: lab.env, status, added, tokens: ghTokens(lab.env, undefined, added), accountToken: ghAccountToken(lab.env, undefined, added), log: line => logs.push(line) });
  const signIn = new GithubSignIn({ setup, api, env: lab.env, host: HOST, added: accounts }); t.after(() => signIn.stop());
  const step = (state: string) => until(() => signIn.view().step?.state === state, `the step ${state}, not ${signIn.view().step?.state}`, 30_000);
  const known = async () => { signIn.check(); await until(() => !signIn.view().looking, "the look ended", 30_000); return signIn.view(); };
  /** The whole press: the code, then the person says yes as `login`. */
  const add = async (login: string, end = "done") => { signIn.add(); await step("code"); lab.github.as = login; await step(end); lab.github.as = null; };
  const remove = async (login: string) => { signIn.remove(login); await until(() => !signIn.view().looking, "the removal ended", 60_000); return signIn.view(); };
  return { accounts, api, signIn, step, known, add, remove, logs };
}

test("add another: signing in and removing leave the computer's gh as it was, and plain gh never shows the new account", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const before = await lab.answers(), w = await worker(t, lab);
  assert.deepEqual((({ login, accounts, added, canAdd }) => ({ login, accounts: [...accounts].sort(), added, canAdd }))(await w.known()), { login: "on", accounts: ["alice", "bob"], added: [], canAdd: "ok" });
  w.signIn.add(); await w.step("code");
  assert.deepEqual([w.signIn.view().step!.code, note(lab.dir)], [CODE, true]);
  assert.deepEqual(await lab.answers(), before, "while the code waits");
  // Ask over and over until the end: a sign-in that shows even for a moment is caught.
  const during = new Set<string>(); let over = false;
  const watch = (async () => { while (!over) during.add(await lab.token()); })();
  lab.github.as = "carol"; await w.step("done"); over = true; await watch;
  assert.deepEqual([...during], [before.plain]);
  assert.deepEqual([await lab.answers(), note(lab.dir)], [before, false], "after the sign-in");
  const view = githubSignInSchema.parse(await w.known());
  assert.deepEqual([[...view.accounts].sort(), view.added, view.step!.login, view.putBack], [["alice", "bob"], [{ login: "carol", lost: false, both: false, why: null }], "carol", null]);
  assert.deepEqual((await w.api.accounts()).at(-1), "carol");
  assert.deepEqual(await w.api.restAs("carol", "user"), { login: "carol" }, "Follow-up reads as it");
  assert.deepEqual(await w.api.restAs(null, "user"), { login: "bob" });
  // A new worker finds it again; the removal is its first act.
  const next = await worker(t, lab); assert.deepEqual(next.accounts.list(), ["carol"]);
  const after = await next.remove("carol");
  assert.deepEqual([after.added, await lab.answers(), note(lab.dir), await readdir(join(lab.dir, "gh"))], [[], before, false, []], "after the removal");
  assert.equal(await lab.token("--user", "carol"), "none", "its login is gone from the keyring");
  assert.deepEqual([...lab.github.hosts].filter(h => !/localhost$|^api$/.test(h) && h !== new URL(lab.base).hostname), [], "nothing went to the real GitHub");
  assert.ok(![JSON.stringify([view, after]), ...w.logs].some(s => s.includes("gho_")), "no token in an answer or a log");
});

test("add another: a worker killed between the sign-in and the switch; the next start puts the computer's gh back", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const before = await lab.answers(), child = await crashed(t, lab, "switch");
  lab.github.as = "carol"; await child.at; lab.github.as = null;
  child.kill(); await child.gone;
  const between = await lab.answers();
  assert.deepEqual([between.plain, between.secure === before.secure, note(lab.dir)], [before.plain, ghFrom(2, 108), true], "only the entry extensions read is off; from 2.108 gh answers them from the account's own");
  const w = await worker(t, lab); await w.accounts.restore();
  assert.deepEqual([await lab.answers(), note(lab.dir), w.accounts.list()], [before, false, ["carol"]], "and the account GitHub said yes to is kept");
});

test("add another: a worker killed while the code waits leaves no gh that signs in later", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice");
  const before = await lab.answers(), child = await crashed(t, lab, "code");
  await child.at; child.kill(); await child.gone;
  const w = await worker(t, lab); await w.accounts.restore();
  assert.deepEqual([await lab.answers(), note(lab.dir), await readdir(join(lab.dir, "gh"))], [before, false, []]);
  const running = async () => { try { process.kill(child.gh(), 0); return !/^\d+ \(.*\) Z/.test(await readFile(`/proc/${child.gh()}/stat`, "utf8").catch(() => "0 (x) Z")); } catch { return false; } };
  t.after(async () => { if (await running()) process.kill(child.gh()); });
  assert.equal(await running(), true, "gh outlives the worker, still waiting");
  lab.github.as = "carol"; await until(async () => !await running(), "the leftover gh ends", 30_000);
  assert.deepEqual([await lab.answers(), await lab.token("--user", "carol")], [before, "none"], "with nobody to hear it, gh stores nothing");
});

test("add another: the person switches accounts during the sign-in; their choice stands", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const w = await worker(t, lab); await w.known();
  w.signIn.add(); await w.step("code");
  assert.equal((await lab.gh("auth", "switch", "--hostname", HOST, "--user", "alice")).code, 0);
  const chosen = await lab.answers();
  lab.github.as = "carol"; await w.step("done");
  assert.deepEqual(await lab.answers(), chosen);
});

test("add another: the computer's account kept in gh's file, not the keyring", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice", "--insecure-storage");
  const before = await lab.answers(), copied = await lab.copied(), w = await worker(t, lab); await w.known();
  await w.add("carol"); assert.deepEqual(await lab.answers(), before, "after the sign-in");
  await w.remove("carol"); assert.deepEqual(await lab.answers(), before, "after the removal");
  assert.equal(await lab.copied(), copied, "the code is never put on the computer's clipboard");
});

test("add another: no keyring at all; a login GitHub ended is said, and Remove takes it away", real, async t => {
  const lab = await ghLab(t), old = "gho_inventedalice".padEnd(40, "0"); lab.github.tokens.set(old, "alice");
  // The computer's login is one an older gh wrote.
  await writeFile(join(lab.env.GH_CONFIG_DIR, "hosts.yml"), `${HOST}:\n    users:\n        alice:\n            oauth_token: ${old}\n    oauth_token: ${old}\n    user: alice\n`);
  const bare = { ...lab, env: { ...lab.env, DBUS_SESSION_BUS_ADDRESS: "" } };
  const w = await worker(t, bare); await w.known(); lab.github.lives = 1; await w.add("carol"); lab.github.lives = 8 * 3600;
  assert.deepEqual((await w.known()).added.map(a => a.lost), [false]);
  // From 2.108 gh deletes a login GitHub refuses to renew; before, GitHub refuses the token.
  for (const kept of [lab.github.tokens, lab.github.renews]) for (const [token, login] of kept) if (login === "carol") kept.delete(token);
  const next = await worker(t, bare); assert.deepEqual((await next.known()).added.map(a => a.lost), [true]);
  assert.deepEqual([(await next.remove("carol")).added, await readdir(join(lab.dir, "gh"))], [[], []]);
});

test("add another: the same account signed in on the computer later stays signed in there when Follow-up's goes", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice");
  const w = await worker(t, lab); await w.known(); await w.add("carol");
  await lab.signIn("carol"); const both = await lab.answers();
  await w.remove("carol");
  assert.deepEqual([await lab.answers(), w.accounts.list()], [both, []]);
  assert.notEqual(await lab.token("--user", "carol"), "none");
});

test("add another: an account the computer has isn't added again, and Cancel leaves nothing behind", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const before = await lab.answers(), w = await worker(t, lab); await w.known();
  w.signIn.add(); await w.step("code"); w.signIn.cancel();
  await until(() => !note(lab.dir), "the note gone", 30_000);
  assert.deepEqual([await lab.answers(), await readdir(join(lab.dir, "gh")), w.signIn.view().step], [before, [], null]);
  await w.add("alice", "already");
  assert.deepEqual([await lab.answers(), w.accounts.list(), w.signIn.view().step!.login], [before, [], "alice"]);
});

test("add another: from gh 2.106 a sign-out asks GitHub to end the token; one GitHub ended already, or can't, still goes", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const before = await lab.answers(), w = await worker(t, lab), folder = join(lab.dir, "gh"); await w.known();
  const asked = () => lab.github.seen.filter(x => x === "DELETE /applications/gh/token").length, ends = ghFrom(2, 106) ? 1 : 0;
  for (const [n, how] of (["works", "no answer from GitHub", "ended at GitHub"] as const).entries()) {
    await w.add("carol"); lab.github.revokes = how === "no answer from GitHub" ? 500 : 204;
    if (how === "ended at GitHub") {
      for (const [token, login] of lab.github.tokens) if (login === "carol") lab.github.tokens.delete(token);
      for (const [token, login] of lab.github.renews) if (login === "carol") lab.github.renews.delete(token);
      w.api.forget!(); assert.equal((await w.known()).added[0]!.lost, true);
    }
    const view = await w.remove("carol");
    assert.deepEqual([view.added, await lab.answers(), await readdir(folder), await lab.token("--user", "carol"), asked()], [[], before, [], "none", ends * (n + 1)], how);
  }
});

test("add another: an expiring login (gh 2.108) renews itself in Follow-up's folder, and the computer's gh answers as before", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice"); await lab.signIn("bob");
  const before = await lab.answers(), w = await worker(t, lab); await w.known();
  lab.github.lives = 1; await w.add("carol"); lab.github.lives = 8 * 3600;
  const next = await worker(t, lab); assert.deepEqual(await next.api.restAs("carol", "user"), { login: "carol" });
  assert.equal(lab.github.renewed > 0, ghFrom(2, 108), `renewed as it runs out: ${lab.github.renewed}`);
  assert.deepEqual([await lab.answers(), (await next.known()).added.map(a => a.lost)], [before, [false]]);
  await next.remove("carol"); assert.deepEqual([await lab.answers(), await lab.token("--user", "carol")], [before, "none"]);
});

test("add another: the account the computer has gets the new login, and it is said", real, async t => {
  const lab = await ghLab(t); await lab.signIn("alice");
  const had = await lab.token(), w = await worker(t, lab); await w.known();
  await w.add("alice", "already");
  const now = await lab.answers(); assert.notEqual(now.plain, had); assert.equal(now.secure, now.plain, "what extensions read is the new one too");
  assert.deepEqual([w.signIn.view().step!.login, w.accounts.list(), note(lab.dir)], ["alice", [], false]);
});

/** A worker of its own that stops dead at one point of adding an account. */
async function crashed(t: { after(fn: () => unknown): void }, lab: Lab, point: "code" | "switch") {
  const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "support", "gh-add-crash.ts"), point], { env: { ...lab.env, LAB_DIR: lab.dir }, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { child.kill("SIGKILL"); });
  let said = ""; child.stdout.on("data", d => { said += d; });
  return { at: until(() => /at the point/.test(said), `the worker at ${point}`, 60_000), gh: () => Number(/gh (\d+)/.exec(said)![1]), kill: () => child.kill("SIGKILL"), gone: new Promise(r => child.once("exit", r)) };
}

/** gh as a stand-in: each command's answer by its first words; `runs` is what was asked, with the folder. */
async function rig(t: { after(fn: () => unknown): void }, over: Record<string, string | false> = {}, env: NodeJS.ProcessEnv = {}) {
  const dir = await tempDir(t as never, "gh-added-"), runs: string[] = [], says: Record<string, string | false> = { "--version": "gh version 2.100.0", "config get": "alice", "auth token": "t", "auth switch": "", "auth logout": "", "auth status": "account alice", ...over };
  const accounts = new GithubAccounts({ dir, binary: bin, env, run: async (_bin, args, e) => {
    const key = args[0] === "--version" ? args[0] : args.slice(0, 2).join(" "), folder = e.GH_CONFIG_DIR?.startsWith(dir);
    runs.push(`${folder ? "ours: " : ""}${args.join(" ")}`);
    const out = folder && key === "config get" ? says.signed ?? false : says[key]!;
    return { code: out === false ? 1 : 0, out: out === false ? key === "config get" ? "could not find key \"user\"" : "no" : out };
  } });
  return { dir, runs, says, accounts };
}

test("add another: not with an old gh, a token set for Paseo, or an account that couldn't be written back; nothing is started", async t => {
  for (const [over, env, can, opened] of [
    [{ "--version": "gh version 2.74.2 (2025-06-17)" }, {}, "old", "old"], [{ "--version": "gh version 2.75.0" }, {}, "ok", "object"], [{ "--version": "gh version 3.0.0" }, {}, "ok", "object"],
    [{}, { GH_TOKEN: "invented" }, null, "no-token"], [{}, { GITHUB_TOKEN: "invented" }, null, "no-token"],
    [{ "auth token": false }, {}, "ok", "no-token"], [{ "config get": false }, {}, "ok", "no-token"],
  ] as const) {
    const r = await rig(t, over, env);
    assert.equal(await r.accounts.can(), can);
    const got = await r.accounts.open();
    assert.equal(typeof got === "string" ? got : "object", opened, JSON.stringify([over, env]));
    assert.equal(note(r.dir), opened === "object", "a note only once something may change");
    assert.ok(!r.runs.some(x => /switch|logout/.test(x)));
  }
});

test("add another: a switch that fails is said with the exact command, kept over a restart, and tried again", async t => {
  const r = await rig(t, { signed: "carol", "auth switch": false });
  const opened = await r.accounts.open(); assert.ok(typeof opened !== "string");
  assert.deepEqual(await opened.close(() => true), { login: "carol", already: false });
  const command = "gh auth switch --hostname github.com --user alice";
  assert.deepEqual([r.accounts.command(), note(r.dir)], [command, true]);
  assert.equal(r.runs.at(-1), command.slice(3), "the very command Follow-up ran");
  await r.accounts.restore(); assert.equal(r.accounts.command(), command);
  r.says["config get"] = "bob"; r.says["auth switch"] = "";
  await r.accounts.restore();
  assert.deepEqual([r.accounts.command(), note(r.dir), r.runs.at(-1)], [null, false, "auth switch --hostname github.com --user bob"], "whoever is active now");
});

test("add another: removing signs out only what is Follow-up's alone, and not at all while gh doesn't answer", async t => {
  const r = await rig(t, { signed: "carol", "auth status": "account alice" }); await mkdir(join(r.dir, "gh", "carol"), { recursive: true });
  const again = () => { const a = new GithubAccounts({ dir: r.dir, binary: bin, env: {}, run: (r.accounts as unknown as { run: never }).run }); return a; };
  r.says["auth status"] = ""; let a = again();
  await assert.rejects(a.remove("carol"), /nothing was removed/);
  assert.deepEqual([a.list(), r.runs.filter(x => /logout/.test(x))], [["carol"], []]);
  r.says["auth status"] = "account alice\naccount carol"; a = again(); await a.remove("carol");
  assert.deepEqual([a.list(), r.runs.filter(x => /logout/.test(x))], [[], []], "the computer has it too");
  await mkdir(join(r.dir, "gh", "carol")); r.says["auth status"] = "account alice"; a = again(); await a.remove("carol");
  assert.deepEqual(r.runs.filter(x => /logout/.test(x)), ["ours: auth logout --hostname github.com --user carol"]);
  await a.remove("../computer"); assert.equal(a.folder("alice"), null, "never the computer's own");
});

/** GitHub with `sees` (the tokens that can see each repository), a computer signed in as `computer`, and carol added. */
function twoAccounts(sees: Record<string, string[]>, computer = ["alice"]) {
  const api = httpApi({
    setup: null, env: {}, base: "http://github.test", status: async () => computer.map(a => `Logged in to github.com account ${a} (keyring)`).join("\n"), added: () => ({ list: () => ["carol"], folder: () => null }),
    tokens: Object.assign(async () => "t-alice", { unmapped: async () => true }), accountToken: async account => `t-${account}`, log: () => {},
    request: (async (url: string, init: { headers: Record<string, string> }) => {
      const who = init.headers.authorization!.replace("bearer t-", ""), may = sees[new URL(url).pathname.split("/").slice(2, 4).join("/")]!.includes(who);
      return new Response(JSON.stringify(may ? { by: who } : { message: "Not Found" }), { status: may ? 200 : 404 });
    }) as unknown as typeof fetch,
  });
  const read = async (repo: string) => (await api.rest(repo, `repos/${repo}/pulls/1`) as { by: string }).by;
  /** Who `gh pr comment`, `gh pr review` and `gh pr merge` run as (ghWriteEnvironment). */
  const writes = async (repo: string) => (await ghWriteEnvironment(repo, r => api.tokenFor(r), {})).GH_TOKEN!.replace("t-", "");
  return { read, writes };
}

test("add another: a write on a repository only the added account can see is made as that account, any other as the computer's", async () => {
  const g = twoAccounts({ "acme/app": ["alice"], "globex/site": ["carol"] });
  for (const [repo, who] of [["acme/app", "alice"], ["globex/site", "carol"]] as const) { assert.equal(await g.read(repo), who); assert.equal(await g.writes(repo), who); }
});

test("add another: an added account comes last also for an owner of its own name", async () => {
  const sees = { "carol/site": ["alice", "carol"], "carol/notes": ["carol"] };
  const g = twoAccounts(sees);
  assert.equal(await g.read("carol/site"), "alice"); assert.equal(await g.writes("carol/site"), "alice");
  // Read as carol first, since her other repository was: written as alice all the same.
  const h = twoAccounts(sees);
  assert.equal(await h.read("carol/notes"), "carol"); assert.equal(await h.read("carol/site"), "carol");
  assert.equal(await h.writes("carol/site"), "alice"); assert.equal(await h.writes("carol/notes"), "carol");
  // Signed in on the computer as well, she is one of the computer's accounts: her own repositories are hers.
  assert.equal(await twoAccounts(sees, ["alice", "carol"]).writes("carol/site"), "carol");
});

test("add another: Follow-up's accounts read last, their token from the computer first; a folder of another name is no account", async t => {
  assert.deepEqual(ownerOrder("acme", ["zoe", "alice", "bob"], ["alice"]), ["bob", "zoe", "alice"]);
  assert.deepEqual(ownerOrder("alice", ["zoe", "alice"], ["alice"]), ["zoe", "alice"], "also for an owner of the same name");
  const asked: string[] = [], added = { list: () => ["carol"], folder: (l: string) => l === "carol" ? "/ours/carol" : null };
  const token = ghAccountToken({ GH_CONFIG_DIR: "/computer" }, async (_b, args, env) => { asked.push(`${env.GH_CONFIG_DIR} ${args.at(-1)}`); if (env.GH_CONFIG_DIR === "/computer" && args.at(-1) === "carol") throw new Error("none"); return args.at(-1) === "nobody" ? "" : "t"; }, () => added);
  await token("carol"); await token("alice"); await token(null);
  assert.deepEqual(asked, ["/computer carol", "/ours/carol carol", "/computer alice", "/computer token"]);
  await assert.rejects(token("nobody"), GithubAuthError);
  const dir = await tempDir(t as never, "gh-added-"); for (const name of ["carol", ".new-1-1", "a b"]) await mkdir(join(dir, "gh", name), { recursive: true });
  await writeFile(join(dir, "gh", "dave"), "");
  assert.deepEqual(new GithubAccounts({ dir, binary: bin, env: {} }).list(), ["carol"]);
});
