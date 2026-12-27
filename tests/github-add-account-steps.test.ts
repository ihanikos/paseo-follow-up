// Every step of adding, cancelling and removing a GitHub account of Follow-up's own, against gh saying no, gh giving no
// answer, and the worker stopping there (the table in docs/prs.md#another-account, invariant 1404).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { RETRY_MS } from "../server/github-signin";
import type { GithubSignInView } from "../shared/github-signin";
import { ghModel, type Trouble } from "./support/gh-model";
import { until } from "./support/until";

type Model = Awaited<ReturnType<typeof ghModel>>;
type Worker = ReturnType<Model["worker"]>;
/** What Settings shows, in one line. */
const shows = (v: GithubSignInView) => [v.step && `${v.step.state}${v.step.login ? ` ${v.step.login}` : ""}`, ...v.added.map(a => a.why ? `${a.login}: ${a.why}` : a.login), v.putBack && "put back"].filter(Boolean).join(", ");
const known = async (w: Worker) => { w.page.check(); await w.quiet(); return w.page.view(); };
/** Follow-up asks again by itself while the page is open. */
const heals = (m: Model, w: Worker) => until(() => { m.clock += RETRY_MS; w.page.view(); return !w.accounts.owed(); }, "nothing is owed");

const MUTE = "The GitHub CLI didn't answer, so nothing was removed. Try again.", PUT = "put-back.json";
/** The step and gh's command; then for gh failing: what is on disk and what Settings shows; for a worker stopping there: what is on disk; and what both come to. */
const TABLE: { step: "open" | "yes" | "cancel" | "remove"; at: string; fails: [disk: string, shows: string]; stops: string; failed: string; stopped: string }[] = [
  { step: "open", at: "computer --version", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "open", at: "computer config get", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "open", at: "computer auth token", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "yes", at: "ours config get", fails: [`.new ${PUT}`, "failed"], stops: `.new ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer auth status", fails: [`.new ${PUT}`, "failed"], stops: `.new ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer config get", fails: [`carol ${PUT}`, "done carol, carol, put back"], stops: `carol ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer auth switch", fails: [`carol ${PUT}`, "done carol, carol, put back"], stops: `carol ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "cancel", at: "ours config get", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "computer auth status", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "ours auth token", fails: ["", ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "ours auth logout", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "computer config get", fails: [PUT, "put back"], stops: PUT, failed: "", stopped: "" },
  { step: "cancel", at: "computer auth switch", fails: [PUT, "put back"], stops: PUT, failed: "", stopped: "" },
  { step: "remove", at: "computer auth status", fails: ["carol", `done carol, carol: ${MUTE}`], stops: "carol", failed: "carol", stopped: "carol" },
  { step: "remove", at: "computer config get", fails: ["carol", `done carol, carol: ${MUTE}`], stops: "carol", failed: "carol", stopped: "carol" },
  { step: "remove", at: "ours auth token", fails: ["", "done carol"], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "remove", at: "ours auth logout", fails: ["carol", "done carol, carol: gh couldn't sign carol out"], stops: `.old ${PUT}`, failed: "carol", stopped: "" },
  { step: "remove", at: "computer auth switch", fails: [PUT, "done carol, put back"], stops: PUT, failed: "", stopped: "" },
];

test("add another: every step, with gh saying no, giving no answer, or the worker stopping there, ends with the computer's gh as it was and no login nobody lists", async t => {
  for (const row of TABLE) for (const how of ["no", "mute", "before", "after"] as Trouble[]) {
    const name = `${row.step}, ${row.at}: ${how}`, m = await ghModel(t), w = m.worker(), trouble = { [row.at]: how };
    if (row.step === "open") { m.trouble = trouble; w.page.add(); }
    else if (row.step === "remove") { await w.add("carol"); m.trouble = trouble; w.page.remove("carol"); }
    else { await w.code(); w.yes("carol"); m.trouble = trouble; if (row.step === "cancel") w.page.cancel(); else w.ends(); }
    let next = w;
    if (how === "no" || how === "mute") {
      await w.quiet();
      assert.deepEqual([m.disk(), shows(w.page.view()).replace(/ \((exit 1|no answer)\).*/, "")], row.fails, name);
      m.trouble = {}; await heals(m, w); await w.quiet();
    } else {
      await until(() => m.reached, name); assert.equal(m.disk(), row.stops, name);
      m.trouble = {}; next = m.worker(); await next.accounts.restore();
    }
    const end = how === "no" || how === "mute" ? row.failed : row.stopped;
    assert.deepEqual([m.disk(), (await known(next)).added.map(a => a.login).join(), m.settled()], [end, end, { halfWay: false, shared: true, stray: [] }], `${name}: in the end`);
  }
});

test("add another: Add waits for what the last worker left, so a sign-in it hadn't finished is not lost", async t => {
  const m = await ghModel(t), first = m.worker(); await first.code(); first.yes("carol");
  m.trouble = { "ours config get": "before" }; first.ends(); await until(() => m.reached, "stopped"); m.trouble = {};
  const w = m.worker(); await w.code(); assert.deepEqual(w.accounts.list(), ["carol"]);
  await w.accounts.restore(); w.page.cancel(); await w.quiet();
  assert.deepEqual([m.disk(), m.settled()], ["carol", { halfWay: false, shared: true, stray: [] }]);
});

test("add another: a Cancel in the last moment is honoured; one that comes later still shows the account", async t => {
  for (const [at, kept] of [["ours config get", []], ["computer auth status", []], ["computer auth switch", ["carol"]]] as const) {
    const m = await ghModel(t); let on = false;
    const w: Worker = m.worker({ run: (bin, args, env) => { const now = on && `${env.GH_CONFIG_DIR === m.computer ? "computer" : "ours"} ${args.slice(0, 2).join(" ")}` === at; if (now) { on = false; assert.deepEqual([w.page.cancel().step, w.page.view().looking], [null, true], "the page keeps reading"); } return m.run(bin, args, env); } });
    await w.code(); w.yes("carol"); on = true; w.ends(); await until(() => !on, at); await w.quiet();
    assert.deepEqual([w.page.view().added.map(a => a.login), w.page.view().step, m.settled()], [kept, null, { halfWay: false, shared: true, stray: [] }], at);
  }
});

test("add another: a Cancel after saying yes as an account the computer has says that its login was replaced", async t => {
  const m = await ghModel(t), w = m.worker(), had = m.ring.get("alice"); await w.code(); w.yes("alice"); w.page.cancel(); await w.quiet();
  assert.notEqual(m.ring.get("alice"), had); assert.deepEqual([w.page.view().step!.state, w.page.view().step!.login, w.accounts.list(), m.settled().shared], ["already", "alice", [], true]);
});

test("add another: gh giving no token is not GitHub refusing the account; a sign-out on the computer that took it along is said", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol");
  m.locked = true; assert.deepEqual((await known(w)).added.map(a => a.lost), [false], "a locked keyring");
  m.locked = false; m.trouble = { "ours auth token": "mute" }; assert.deepEqual((await known(w)).added.map(a => a.lost), [false]);
  m.trouble = {}; m.ring.delete("carol"); assert.deepEqual((await known(w)).added.map(a => a.lost), [true], "gh has it no more");
  m.ring.set("carol", "ended"); m.dead.add("ended"); assert.deepEqual((await known(w)).added.map(a => a.lost), [true], "GitHub refuses it");
});

test("add another: whether the computer is signed in comes from its own accounts, never from Follow-up's", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); m.dead.add(m.ring.get("alice")!);
  assert.equal((await known(w)).login, "refused");
  m.trouble = { "computer auth status": "mute" }; assert.equal((await known(w)).login, "on", "gh not saying who is there is no refusal");
});

test("add another: the command names the account active now, and the row goes by itself once gh is right", async t => {
  const m = await ghModel(t); m.signIn("bob"); m.switchTo("alice"); const w = m.worker(); m.trouble = { "computer auth switch": "no" }; await w.add("carol");
  assert.match(w.page.view().putBack!, /--user alice$/);
  m.switchTo("bob"); await until(() => { m.clock += RETRY_MS; return /--user bob$/.test(w.page.view().putBack ?? ""); }, "bob's command");
  // The row goes first, then the note in Follow-up's folder: wait for both.
  m.trouble = {}; await until(() => { m.clock += RETRY_MS; return w.page.view().putBack === null && !w.accounts.owed(); }, "the row gone, and nothing owed");
  assert.deepEqual([m.read(m.computer).user, m.settled()], ["bob", { halfWay: false, shared: true, stray: [] }]);
});

test("add another: an account the computer signs in to later is the computer's too, and is not signed out with ours", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); assert.equal((await known(w)).added[0]!.both, false);
  m.signIn("carol"); const v = await known(w);
  assert.deepEqual([[...v.accounts].sort(), v.added.map(a => [a.login, a.both])], [["alice", "carol"], [["carol", true]]]);
  // Its list of accounts can't be read: not "no accounts", so nothing is signed out.
  m.trouble = { "computer auth status": "no", "computer config get": "no" }; w.page.remove("carol"); assert.deepEqual(w.page.view().added, [], "gone from the page at once"); await w.quiet();
  assert.equal(w.page.view().added[0]!.why, MUTE); assert.ok(m.ring.has("carol"));
  m.trouble = {}; w.page.remove("carol"); await w.quiet();
  assert.deepEqual([w.page.view().added, m.disk(), m.ring.has("carol"), m.runs.some(x => /logout/.test(x))], [[], "", true, false]);
});

test("add another: with a gh that hangs one retry runs at a time, the next is counted from its end, and Remove, Add and Cancel wait for that one only", async t => {
  const SWITCH = "computer auth switch", settle = () => new Promise<void>(done => setImmediate(done));
  for (const press of ["remove", "add", "cancel"] as const) {
    const m = await ghModel(t); let hangs = false; const held: (() => void)[] = [];
    // gh hangs on the switch back until it is given up on, as after execFile's 15 s.
    const w = m.worker({ run: (bin, args, env) => hangs && env.GH_CONFIG_DIR === m.computer && args[1] === "switch" ? new Promise(done => held.push(() => done({ code: null, out: "" }))) : m.run(bin, args, env) });
    m.trouble = { [SWITCH]: "mute" }; await w.add("carol"); m.trouble = {}; hangs = true;
    /** The page open for this long, reading every second. */
    const reads = async (ms: number) => { for (let at = 0; at < ms; at += 1_000) { m.clock += 1_000; w.page.view(); await settle(); } };
    const givesUp = async () => { await until(() => held.length > 0, `${press}: gh hangs`); held.shift()!(); await settle(); };
    await reads(300_000); await until(() => held.length > 0, "a retry hangs"); await givesUp(); for (let i = 0; i < 20; i++) await settle();
    assert.equal(held.length, 0, `${press}: five minutes left one retry, not a queue of them`);
    w.page.view(); await reads(RETRY_MS - 1_000); assert.equal(held.length, 0, `${press}: not again until ${RETRY_MS} ms after it ended`);
    await reads(1_000); await until(() => held.length === 1, `${press}: then again`); await reads(60_000);
    const before = m.runs.length;
    if (press === "remove") w.page.remove("carol"); else w.page.add();
    for (let i = 0; i < 20; i++) await settle(); // Add has looked at the login and waits behind the retry
    if (press === "cancel") w.page.cancel();
    // Pressing Try again meanwhile adds none either.
    if (press === "remove") { w.page.restore(); w.page.restore(); }
    await givesUp();
    if (press === "remove") { await until(() => m.runs.slice(before).some(x => /logout/.test(x)), "carol is signed out after that one"); await givesUp(); }
    await w.quiet(); assert.equal(held.length, 0, `${press}: waited for that one only`);
    assert.deepEqual([w.accounts.list(), w.page.view().step?.state ?? null], [press === "remove" ? [] : ["carol"], press === "add" ? "no-token" : press === "cancel" ? null : "done"], press);
    hangs = false; await heals(m, w); assert.deepEqual(m.settled(), { halfWay: false, shared: true, stray: [] }, press);
  }
});

test("add another: an added account stays listed and can be removed while the computer's login is refused or signed out; only Add needs one that works", async t => {
  for (const how of ["refused", "signed-out"] as const) {
    const m = await ghModel(t), w = m.worker(); await w.add("carol");
    if (how === "refused") m.dead.add(m.ring.get("alice")!); else { m.signIn("carol"); assert.equal((await known(w)).added[0]!.both, true); m.signOut("carol"); m.signOut("alice"); m.ring.set("carol", "again"); }
    const v = await known(w); assert.deepEqual([v.login, v.added.map(a => [a.login, a.both]), v.canAdd], [how, [["carol", false]], null], "signed out, the computer uses none");
    w.page.remove("carol"); await w.quiet();
    assert.deepEqual([w.page.view().added, m.disk(), m.ring.has("carol")], [[], "", false], how);
  }
});

test("add another: the page keeps reading while something is owed that nothing on it says, so a cancelled sign-in is signed out while it is open", async t => {
  const m = await ghModel(t), w = m.worker(); await w.code(); w.yes("carol"); m.trouble = { "ours auth logout": "no" }; w.page.cancel();
  await until(() => m.disk() === `.old ${PUT}` && !w.accounts.command(), "gh couldn't sign it out");
  for (let i = 0; i < 20; i++) await new Promise<void>(done => setImmediate(done));
  const v = w.page.view(); assert.deepEqual([v.step, v.putBack, v.looking], [null, null, true]);
  m.trouble = {}; await until(() => { m.clock += RETRY_MS; return !w.page.view().looking; }, "the page is done");
  assert.deepEqual([m.disk(), m.settled()], ["", { halfWay: false, shared: true, stray: [] }]);
});

test("add another: signing in again to an account of ours, finished only by a retry, takes the failure off the page and reads with the new login", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); m.ring.set("carol", "ended"); m.dead.add("ended"); assert.equal((await known(w)).added[0]!.lost, true);
  await w.code(); w.yes("carol"); m.trouble = { "computer auth status": "mute" }; w.ends(); await w.quiet();
  assert.equal(w.page.view().step?.state, "failed"); const forgot = w.forgot();
  m.clock += RETRY_MS; w.page.view(); for (let i = 0; i < 20; i++) await new Promise<void>(done => setImmediate(done));
  assert.deepEqual([w.page.view().step?.state, w.forgot()], ["failed", forgot], "still not finished: still said");
  m.trouble = {}; await heals(m, w); await w.quiet();
  assert.deepEqual([w.page.view().step, w.page.view().added.map(a => [a.login, a.lost]), w.forgot() > forgot], [null, [["carol", false]], true]);
});

test("add another: nothing can come between the last look at Cancel and the account's move, also over a folder that was there", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol");
  const opened = await w.accounts.open(); assert.ok(typeof opened !== "string"); m.login(opened.env.GH_CONFIG_DIR!, "carol");
  let asked = 0, then = "";
  await opened.close(() => { if (++asked === 2) queueMicrotask(() => { then = m.disk(); }); return true; });
  assert.deepEqual([asked, then], [2, `carol ${PUT}`], "a Cancel right after the last yes finds the account moved");
  // Cancelled at that last look: the one that was there stays.
  const again = await w.accounts.open(); assert.ok(typeof again !== "string"); m.login(again.env.GH_CONFIG_DIR!, "carol"); asked = 0;
  await again.close(() => ++asked < 2); assert.deepEqual([w.accounts.list(), m.disk(), m.ring.has("carol")], [["carol"], "carol", true]);
});

test("add another: a login of the computer's replaced by a sign-in is said also when only a retry, or the next worker, finds it", async t => {
  for (const how of ["retry", "cancelled", "next worker"] as const) {
    const m = await ghModel(t), w = m.worker(), had = m.ring.get("alice"); await w.code(); w.yes("alice"); m.trouble = { "computer auth status": "mute" };
    if (how === "cancelled") w.page.cancel(); else w.ends();
    await w.quiet(); assert.equal(w.page.view().step?.state, how === "cancelled" ? undefined : "failed", how);
    m.trouble = {}; const next = how === "next worker" ? m.worker() : w, forgot = next.forgot();
    if (how === "next worker") await next.accounts.restore(); else await heals(m, w);
    await until(() => next.page.view().step?.state === "already", `${how}: said`);
    assert.deepEqual([next.page.view().step!.login, next.page.view().step!.add, m.ring.get("alice") !== had, next.forgot() > forgot, m.disk()], ["alice", true, true, true, ""], how);
    await next.code(); next.page.cancel(); await next.quiet(); assert.equal(next.page.view().step, null, `${how}: said once`);
  }
});

test("add another: a removal finished later doesn't say the computer's login of that account was replaced", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); m.signIn("carol"); m.trouble = { "computer auth switch": "before" };
  w.page.remove("carol"); await until(() => m.reached, "stopped"); m.trouble = {};
  mkdirSync(join(m.dir, "gh", ".old-carol")); m.write(join(m.dir, "gh", ".old-carol"), { user: "carol", users: ["carol"] });
  const next = m.worker(); await next.accounts.restore();
  assert.deepEqual([(await known(next)).step, m.disk(), m.ring.has("carol")], [null, "", true]);
});

test("add another: where gh keeps logins in its file, an added one that is gone from there is said, and Remove still works", async t => {
  const m = await ghModel(t); m.signOut("alice"); m.plain = true; m.signIn("alice"); const w = m.worker(); await w.add("carol");
  assert.deepEqual((await known(w)).added.map(a => a.lost), [false]);
  // What gh 2.108 does with a login GitHub refuses to renew.
  const folder = w.accounts.folder("carol")!; m.write(folder, { ...m.read(folder), oauth_token: {} });
  const next = m.worker(); assert.deepEqual((await known(next)).added.map(a => a.lost), [true]);
  next.page.remove("carol"); await next.quiet(); assert.deepEqual([next.page.view().added, m.disk()], [[], ""]);
});

test("add another: while gh can't reach the keyring nothing is signed out, so Remove never leaves a login nobody lists", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); m.locked = true;
  w.page.remove("carol"); await until(() => !!w.page.view().added[0]?.why, "Remove says why");
  assert.match(w.page.view().added[0]!.why!, /keyring/); assert.deepEqual([m.runs.some(x => /logout/.test(x)), w.accounts.list()], [false, ["carol"]]);
  m.locked = false; w.page.remove("carol"); await w.quiet();
  assert.deepEqual([w.page.view().added, m.disk(), m.settled()], [[], "", { halfWay: false, shared: true, stray: [] }]);
});

test("sign-in: gh leaves the clipboard alone from 2.101, where it copies by itself; an older gh isn't given a flag it may not know", async t => {
  for (const [version, flag] of [["2.75.0", false], ["2.100.0", false], ["2.101.0", true], ["3.0.0", true]] as const) for (const own of [false, true]) {
    const m = await ghModel(t); m.version = version; if (own) m.signOut("alice");
    const w = m.worker(); if (own) w.page.start(); else w.page.add(); await until(() => m.runs.some(x => x.startsWith("start ")), "gh started");
    assert.equal(m.runs.find(x => x.startsWith("start ")), `start auth login --hostname github.com --web${flag ? " --clipboard=false" : ""}`, `${version}, ${own ? "Sign in" : "Add"}`);
  }
});

test("sign-in: a login made in a terminal while gh is asked its version is noticed, so ours never starts", async t => {
  const m = await ghModel(t); m.signOut("alice"); let asked = 0;
  const w = m.worker({ run: async (bin, args, env) => { const said = await m.run(bin, args, env); if (args[0] === "--version" && ++asked === 1) m.signIn("alice"); return said; } });
  w.page.start(); await until(() => m.runs.some(x => x.startsWith("start ")) || asked > 0 && w.page.view().step?.state !== "starting", "the press is over or gh started");
  assert.deepEqual([w.page.view().step, m.runs.filter(x => x.startsWith("start "))], [null, []]);
  assert.equal((await known(w)).login, "on");
});
