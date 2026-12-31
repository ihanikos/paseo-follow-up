/**
 * run-on-the-card: Run on an ask's command. The worker's part (one terminal per ask, what its end does, when its tab
 * closes) with a fake Paseo and a shell whose lines the test writes, and the card, drawn. What the terminal shows is
 * terminal-screen.test.ts; the shells themselves are terminal-runs.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { lastingApi } from "../server/lasting-api";
import { CLOSE_AFTER_MS, STARTED_WITHIN_MS, TerminalRuns, type RunTerminals } from "../server/terminal-runs";
import { lostMessage, SECRET_WORD } from "../shared/terminal-run";
import { rowChips } from "../shared/row-chips";
import { shortFolder } from "../shared/terminal-command";
import { risksOf } from "../shared/hard-to-undo";
import { TERMINAL_COLOURS } from "../server/terminal-screens";
import { isSignIn } from "../shared/terminal-screen";
import { messageSender } from "../shared/message-sender";
import type { ScreenEvent } from "../shared/terminal-screen";
import { rm, tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const ask = { workspaceId: "ws-1", command: "make deploy" };

/** A Paseo whose shell is ready at once, and writes what the test says. */
async function worker(t: { after(f: () => unknown): void }, over: { ready?: boolean; writes?: () => boolean; born?: () => string | null; dir?: string } = {}) {
  const dir = over.dir ?? join(await tempDir(t as never, "run-on-the-card-"), "terminal-runs"), heard: string[] = [], made: { args: string[]; size: { cols: number } }[] = [], writes: string[] = [], killed: string[] = [];
  let settled = 0; const at = { now: 100_000, up: true, asked: true, saves: true };
  const terminals: RunTerminals = {
    async create(o) { made.push(o); if (over.ready !== false) await writeFile(join(o.args[1]!, "events"), "ready 1 42\n"); return { id: `t${made.length}` }; },
    ref: id => ({ async write(d) { if (over.writes?.() === false) throw new Error("terminal is gone"); writes.push(`${id} ${JSON.stringify(d)}`); return d.length; }, async kill() { killed.push(id); } }),
  };
  const runs = new TerminalRuns(dir, { shell: () => "/bin/bash", asked: async () => at.asked, now: () => at.now, alive: () => at.up, terminals: () => terminals,
    worked: async (_r, e) => { heard.push(`worked ${e.code}`); }, failed: async (_r, e) => { heard.push(`failed ${e.code}`); }, started: async r => { heard.push(`started ${r.terminal}`); }, lost: async () => { heard.push("lost"); }, settled: async () => { if (!at.saves) throw new Error("can't save"); settled++; const end = heard.at(-1); if (/^started/.test(end ?? "started")) heard.push("unstarted"); }, born: async () => over.born?.() ?? "this one" });
  t.after(() => runs.stop());
  const shell = (text: string, n = 0) => appendFile(join(made[n]!.args[1]!, "events"), text);
  return { runs, dir, get settled() { return settled; }, heard, made, writes, killed, at, shell, folder: (n = 0) => made[n]!.args[1]! };
}

test("Run types the ask's own words and Enter once, however often and from wherever it is pressed", async t => {
  const w = await worker(t);
  assert.deepEqual(await Promise.all([w.runs.run({ ...ask, cols: 92 }), w.runs.run({ ...ask, cols: 41 })]), ["t1", "t1"], "two cards, one terminal");
  assert.deepEqual([w.made.length, w.made[0]!.size.cols], [1, 92]);
  // Ctrl+U first, so nothing already typed at that prompt runs with it.
  assert.deepEqual(w.writes, [`t1 ${JSON.stringify("\x15make deploy\r")}`]); assert.deepEqual(w.heard, ["started t1"]);
  await w.shell(`start 1 ${b64("make deploy")}\n`);
  assert.equal(await w.runs.run({ ...ask, cols: 92 }), "t1"); assert.equal(w.writes.length, 1, "pressed while it runs: nothing is typed");
});

test("a run's terminal is reached over the worker's own connection, never over a request's client", async () => {
  // Paseo 0.23 ends a request's client with its answer; a run is read and its tab closed long after.
  const did: string[] = []; let made = 0;
  const lasting = lastingApi(work => work({ n: ++made } as never), client => { const { n } = client as unknown as { n: number }; return { terminals: {
    create: async () => ({ id: `t${n}` }), ref: (id: string) => ({ write: (d: string) => { did.push(`${n} ${id} ${d}`); return 1; }, kill: async () => { did.push(`${n} ${id} closed`); }, capture: async (o: { start: number }) => { did.push(`${n} ${id} read ${o.start}`); return { lines: ["done"] }; } }),
  } }; }).terminals;
  const { id } = await lasting.create({ workspaceId: "ws-1", name: "deploy", command: "bash", args: [], size: { rows: 24, cols: 80 } }), tab = lasting.ref(id);
  await tab.write("y"); assert.deepEqual(await tab.capture!({ start: 0 }), { lines: ["done"] }); await tab.kill();
  assert.deepEqual(did, ["2 t1 y", "3 t1 read 0", "4 t1 closed"], "the connection is taken anew each time, also for a tab kept from before");
  const old = lastingApi(work => work({} as never), () => ({})).terminals;
  await assert.rejects(old.ref("t1").kill(), /can't run commands from a card/, "a Paseo without terminals");
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /terminals: \(\) => api\.terminals,/);
});

test("a failure is told at once, and Run again uses the same tab unless the developer went on in it", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 });
  await w.shell(`start 100000 ${b64("make deploy")}\nend 101000 3\n`); w.at.now = 101_000;
  await w.runs.read(); await w.runs.read(); assert.deepEqual(w.heard, ["started t1", "failed 3"], "once, without the wait a typed one gets");
  await w.runs.run({ ...ask, cols: 80 }); assert.equal(w.made.length, 1); assert.equal(w.writes.length, 2);
  await w.shell(`start 102000 ${b64("make deploy")}\nend 103000 4\nother 104000\n`); w.at.now = 104_000; await w.runs.read();
  assert.equal(await w.runs.run({ ...ask, cols: 80 }), "t2", "they typed something else there: it is their tab now");
  assert.deepEqual(w.killed, []);
});

test("a run that worked settles its ask, and its tab closes a little later, never while it is used", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 });
  await w.shell(`start 100000 ${b64("make deploy")}\nend 101000 0\n`); w.at.now = 101_000;
  await w.runs.read(); assert.deepEqual(w.heard, ["started t1", "worked 0"]); assert.equal(w.settled, 1, "its settled ask doesn't go on saying Running"); w.at.asked = false;
  await w.runs.read(); assert.deepEqual(w.killed, [], "its last lines can be read");
  w.at.now += CLOSE_AFTER_MS; await w.runs.read(); assert.deepEqual(w.killed, ["t1"]); assert.ok(!existsSync(w.folder()));
  const used = await worker(t); await used.runs.run({ ...ask, cols: 80 });
  await used.shell(`start 100000 ${b64("make deploy")}\nend 101000 0\nother 102000\n`); used.at.now = 101_000 + CLOSE_AFTER_MS;
  await used.runs.read(); await used.runs.read(); assert.deepEqual(used.killed, [], "something else was typed there"); assert.equal(used.runs.open, 0);
});

test("a terminal closed before the command ended is told as that, never as worked or failed", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 });
  await w.shell(`start 100000 ${b64("make deploy")}\n`); await w.runs.read(); w.at.up = false; await w.runs.read(); await w.runs.read();
  assert.deepEqual(w.heard, ["started t1", "lost"]);
  const said = lostMessage("make deploy"); assert.equal(messageSender(said).kind, "follow-up"); assert.doesNotMatch(said, /exit code/);
});

test("after a sign-in, Run again gets a new tab, so its rows never come back", async t => {
  for (const [command, mark] of [["make deploy", true], ["gcloud auth login", false]] as const) {
    const w = await worker(t); await w.runs.run({ ...ask, command, cols: 80 }); if (mark) await w.runs.signedIn("t1");
    await w.shell(`start 100000 ${b64(command)}\nend 101000 1\n`); w.at.now = 101_000; await w.runs.read();
    assert.equal(await w.runs.run({ ...ask, command, cols: 80 }), "t2"); assert.deepEqual(w.killed, ["t1"]); assert.ok(!w.runs.hears("t1") && w.runs.hears("t2"));
  }
});

test("a run whose files are gone is told as lost, so its ask never says Running for good", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 }); await rm(w.folder(), { recursive: true }); await w.runs.read();
  assert.deepEqual(w.heard, ["started t1", "lost"]); assert.equal(w.runs.open, 0);
});

// running-means-heard: an ask says Running only while a run is here that will hear its end.
test("running-means-heard: a tab closed before the command started, and words that couldn't be typed, bring Run back", async t => {
  const closed = await worker(t); await closed.runs.run({ ...ask, cols: 80 }); closed.at.up = false; await closed.runs.read();
  assert.deepEqual(closed.heard, ["started t1", "unstarted"]); assert.equal(closed.runs.open, 0);
  let up = false; const first = await worker(t, { writes: () => up });
  await assert.rejects(first.runs.run({ ...ask, cols: 80 }), /terminal is gone/); assert.deepEqual(first.heard, ["started t1", "unstarted"]); assert.equal(first.runs.open, 0);
  up = true; const again = await worker(t, { writes: () => up }); await again.runs.run({ ...ask, cols: 80 });
  await again.shell(`start 100000 ${b64("make deploy")}\nend 101000 3\n`); await again.runs.read(); up = false;
  await assert.rejects(again.runs.run({ ...ask, cols: 80 }), /terminal is gone/); assert.deepEqual(again.heard, ["started t1", "failed 3", "started t1", "unstarted"]); assert.ok(!again.runs.hears("t1"));
});

test("running-means-heard: another command reported, or none at all, takes Running back after a few seconds; a late start brings it on", async t => {
  for (const lines of ["", `start 100100 ${b64("git old")}\nend 100200 0\n`, "other 100100\n"]) {
    const w = await worker(t); await w.runs.run({ ...ask, cols: 80 }); assert.ok(existsSync(join(w.folder(), "typed")), "the shell can tell the line is Run's"); if (lines) await w.shell(lines);
    await w.runs.read(); assert.deepEqual(w.heard, ["started t1"], "it may still come"); assert.equal(await w.runs.run({ ...ask, cols: 80 }), "t1", "and is never typed twice"); assert.equal(w.writes.length, 1);
    w.at.now += STARTED_WITHIN_MS; await w.runs.read(); await w.runs.read(); assert.deepEqual(w.heard, ["started t1", "unstarted"], "once"); assert.ok(!w.runs.hears("t1"));
    assert.ok(!existsSync(join(w.folder(), "typed")), "a line typed there later is never taken for Run's");
    await w.shell(`start 106000 ${b64("make deploy")}\n`); await w.runs.read(); assert.deepEqual(w.heard.slice(2), ["started t1"], "a slow shell"); assert.ok(w.runs.hears("t1"));
    await w.shell("end 107000 0\n"); await w.runs.read(); assert.deepEqual(w.heard.slice(3), ["worked 0"]);
  }
  const stuck = await worker(t); await stuck.runs.run({ ...ask, cols: 80 }); stuck.at.now += STARTED_WITHIN_MS; await stuck.runs.read();
  assert.equal(await stuck.runs.run({ ...ask, cols: 80 }), "t2"); assert.deepEqual(stuck.killed, ["t1"], "words that still stand there never run beside the new ones");
});

test("running-means-heard: an ask that couldn't be saved is settled on the next look, and a later worker settles what the last one left", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 }); w.at.up = false; w.at.saves = false; await w.runs.read(); assert.equal(w.runs.open, 1, "not forgotten");
  w.at.saves = true; await w.runs.read(); assert.deepEqual(w.heard, ["started t1", "unstarted"]); assert.equal(w.runs.open, 0);
  const old = await worker(t); await old.runs.run({ ...ask, cols: 80 }); await old.runs.stop();
  const next = await worker(t, { dir: old.dir }); await next.runs.restore(); assert.ok(next.runs.hears("t1")); next.at.now += STARTED_WITHIN_MS; await next.runs.read(); assert.deepEqual(next.heard, ["unstarted"]);
});

test("running-means-heard: an ask closed while its command runs has the mark taken off too", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, cols: 80 }); await w.shell(`start 100000 ${b64("make deploy")}\n`); await w.runs.read(); w.at.asked = false; await w.runs.read();
  assert.deepEqual([w.settled, w.runs.open], [1, 0]);
});

test("running-means-heard: after a computer restart another program with the shell's number isn't the shell", async t => {
  for (const [born, heard, open] of [["another one", ["lost"], 0], ["this one", [], 1], [null, [], 1]] as const) {
    const old = await worker(t); await old.runs.run({ ...ask, cols: 80 }); await old.shell(`start 100000 ${b64("make deploy")}\n`); await old.runs.read(); await old.runs.stop();
    const next = await worker(t, { dir: old.dir, born: () => born ?? "" }); await next.runs.restore(); await next.runs.read(); assert.deepEqual([next.heard, next.runs.open], [heard, open], String(born));
  }
});

test("an ask stored with characters the card can't show is never typed, and no terminal opens for it", async t => {
  const w = await worker(t); await assert.rejects(w.runs.run({ ...ask, command: "make deploy \u202egnp.sh", cols: 80 }), /what the card shows must be what runs/);
  assert.deepEqual([w.made.length, w.writes, w.heard], [0, [], []]);
});

test("Home's row offers no Done while the command runs, and has it back after", () => {
  const brief = { id: "b1", kind: "action", state: "open" }, row = (running?: boolean) => rowChips({ key: "action", agentId: "a1", workspaceId: null, brief: { ...brief, ...(running ? { running } : {}) }, questions: [] } as never);
  assert.equal(row(true), null); assert.deepEqual(row()?.chips, [{ kind: "done" }]);
  const q = { id: "Q1", title: "Deploy", question: "Deploy", options: [{ letter: "A", label: "Done", consequence: "Tells the agent it's done." }], need: "action", answer: null, closed: null };
  const asked = (running?: object) => rowChips({ key: "action", agentId: null, workspaceId: "ws-1", brief: null, questions: [{ ...q, running }] } as never)?.chips.map(c => c.kind);
  assert.deepEqual([asked({ terminal: "t1", at: "2026-01-01T00:00:00.000Z" }), asked()], [["read"], ["done", "read"]]);
  const at = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  assert.match(at("../client/brief.tsx"), /const moves = reply !== null \|\| !!\(doneQ \?\? b\)\.running/); assert.match(at("../client/questions.tsx"), /const waits = doneOnly && !!q\.running;/); assert.match(at("../client/questions.tsx"), /\{doneOnly && !waits && <Button/);
});

test("a long folder keeps its start and its end", () => {
  assert.equal(shortFolder("~/shop"), "~/shop"); assert.equal(shortFolder("~/work/clients/acme/monorepo/services/checkout"), "~/work/\u2026/services/checkout");
});

// ---------- the card ----------

const HOST = "srv_test", subscribed = new Map<string, (e: ScreenEvent) => void>();
const native = await import("@getpaseo/plugin/client" as string) as { terminalHost: { set(h: object): void }; paseoHost: { set(p: unknown): void }; rpc: { reply: (name: string, input: any) => unknown }; rpcCalls: { name: string; input: any }[] };
const react = await import("react");
native.terminalHost.set({ useTerminals: () => [], useSubscription: (_c: unknown, input: { terminal: string }, on: (e: ScreenEvent) => void) => { react.useEffect(() => { subscribed.set(input.terminal, on); return () => { subscribed.delete(input.terminal); }; }, [input.terminal]); } });
const typed: string[] = [], terminals = { create: async () => ({ id: "t9" }), ref: (r: unknown) => typeof r === "string" ? { write: (d: string) => { typed.push(d); return 1; }, kill: async () => { typed.push("kill"); } } : { focus() {} } };
native.paseoHost.set({ terminals });
const { CommandRow } = await import("../client/command-row"); const { echoRows } = await import("../client/run-terminal"); const { noteLastKnownHost } = await import("../client/last-known");

const screen = (over: Partial<ScreenEvent> = {}): ScreenEvent => ({ drop: 0, n: 1, set: [[0, [{ t: "Apply? (y/N) " }]]], cursor: [0, 13], site: null, code: null, back: null, keep: 1, sign: false, ...over });
/** The worker's answer about a command, by its own rules. */
const answers = (name: string, input: any) => name === "follow.command-run" ? { can: true, host: "dev-box", folder: "~/acme-app", terminal: input.run ? "t1" : null, risks: risksOf(input.command), signIn: isSignIn(input.command), share: !SECRET_WORD.test(input.command), colours: TERMINAL_COLOURS } : {};
const seen = { y: 100 };
async function draw(t: { after(f: () => unknown): void }, props: object): Promise<Rendered> {
  let r!: Rendered; noteLastKnownHost(HOST);
  const el = (p: object) => createElement(CommandRow, { command: "make deploy", workspaceId: "ws-1", theme, compact: false, ...p });
  await act(async () => { r = create(el(props), { createNodeMock: () => ({ measureInWindow: (f: (...n: number[]) => void) => f(0, seen.y, 300, 200), focus() {}, scrollToEnd() {} }) }); });
  t.after(() => act(async () => { r.unmount(); }));
  return Object.assign(r, { props: (p: object) => act(async () => { r.update(el(p)); }) });
}
const buttons = (r: Rendered) => r.root.findAll((n: TestNode) => n.type === "Pressable" && n.props.accessibilityRole === "button");
const text = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(text).join("");
const button = (r: Rendered, name: RegExp) => buttons(r).find(b => name.test(text(b)));
const running = { at: new Date().toISOString(), terminal: "t1" };

test("the card: Run asks the worker, and shows where it runs before it does", async t => {
  native.rpc.reply = answers;
  const r = await draw(t, {}); assert.match(text(r.root), /dev-box.*~\/acme-app/);
  assert.deepEqual(native.rpcCalls.filter(c => c.input.run), [], "drawing the card runs nothing"); assert.equal(subscribed.size, 0);
  await act(async () => { button(r, /^Run$/)!.props.onPress(); });
  const [press] = native.rpcCalls.filter(c => c.input.run); assert.equal(press!.input.command, "make deploy"); assert.ok(press!.input.run.cols >= 40);
});

test("the card: the output is shared unless switched off, Run again remembers it, and a sign-in has no switch", async t => {
  native.rpc.reply = answers;
  const pressed = () => native.rpcCalls.filter(c => c.input.run && c.input.command === "make share").map(c => c.input.run.share);
  const toggle = (r: Rendered) => r.root.findAll(n => n.props.accessibilityRole === "switch" && typeof n.props.onPress === "function")[0];
  const r = await draw(t, { command: "make share" }); assert.equal(toggle(r)!.props["aria-checked"], true);
  await act(async () => { button(r, /^Run$/)!.props.onPress(); }); assert.deepEqual(pressed(), [true]);
  await act(async () => { toggle(r)!.props.onPress(); });
  const again = await draw(t, { command: "make share", ran: { code: 3, ms: 40, at: new Date().toISOString() } }); assert.equal(toggle(again)!.props["aria-checked"], false, "the card drawn again");
  await act(async () => { button(again, /^Run again$/)!.props.onPress(); }); assert.deepEqual(pressed(), [true, false]);
  const login = await draw(t, { command: "gcloud auth login" }); assert.ok(!toggle(login)); assert.match(text(login.root), /hears only whether it worked/);
  const failed = (o: object) => draw(t, { command: "make share", ran: { code: 3, ms: 40, at: new Date().toISOString(), ...o } });
  assert.match(text((await failed({ signIn: true })).root), /It asked for a sign-in, so the agent didn't get the output\./); assert.doesNotMatch(text((await failed({})).root), /asked for a sign-in/);
  // A command that names a secret starts unshared, and the developer can still share it.
  const token = await draw(t, { command: "make deploy-token" }); assert.equal(toggle(token)!.props["aria-checked"], false);
  // What can still reach the agent stands under the switch before it goes on, and while it is on.
  const limit = /a password in plain words or a short code reaches the agent too/; assert.match(text(token.root), limit); assert.match(text(r.root), limit); assert.doesNotMatch(text(login.root), limit);
  await act(async () => { toggle(token)!.props.onPress(); }); assert.equal(toggle(token)!.props["aria-checked"], true);
});

test("the card: a sign-in that ends on localhost takes its last address where one types", async t => {
  native.rpc.reply = (name: string, input: any) => name === "follow.sign-in-answer" ? { ok: true } : answers(name, input);
  const r = await draw(t, { running: { ...running, terminal: "t7" } }), paste = (v: string) => act(async () => { r.root.findAll(n => typeof n.props.onChangeText === "function")[0]!.props.onChangeText(`\u200b${v}`); });
  const sent = () => native.rpcCalls.filter(c => c.name === "follow.sign-in-answer").map(c => c.input), last = "http://localhost:8085/?state=made-up&code=made-up-too"; typed.length = 0;
  await act(async () => { subscribed.get("t7")!(screen()); }); assert.doesNotMatch(text(r.root), /Last page/);
  await paste(last); assert.deepEqual([sent(), typed.splice(0)], [[], [last]], "nothing here ends on localhost: it is only text");
  await act(async () => { subscribed.get("t7")!(screen({ site: "https://accounts.example.com/o/auth", back: "localhost:8085", sign: true })); });
  assert.match(text(r.root), /Last page doesn't open\? Copy its address and paste it into the terminal\./);
  await paste("y"); await paste("http://localhost:9000/?code=x"); assert.deepEqual([sent(), typed.splice(0)], [[], ["y", "http://localhost:9000/?code=x"]], "another port is only text");
  await paste(`${last}\n`); assert.deepEqual([sent(), typed.splice(0)], [[{ terminal: "t7", address: last }], []], "the code never goes into the terminal");
  // It came back: the card asks no more, and the same paste again is still the worker's to judge, never typed.
  await act(async () => { subscribed.get("t7")!(screen({ sign: true, came: ["localhost:8085"] })); }); assert.doesNotMatch(text(r.root), /Last page/);
  await paste(last); assert.deepEqual([sent().length, typed.splice(0)], [2, []]); await paste("http://localhost:9000/?code=x"); assert.deepEqual([sent().length, typed.splice(0)], [2, ["http://localhost:9000/?code=x"]]);
});

const drawnUntil = (what: string, done: () => boolean) => until(async () => { await act(async () => { await new Promise(f => setImmediate(f)); }); return done(); }, what, 5_000);
test("the card reads the terminal only while the command runs and it is on screen, once more when it ended, and says how it ended", async t => {
  const r = await draw(t, { running }) as Rendered & { props(p: object): Promise<void> };
  assert.ok(subscribed.has("t1")); await act(async () => { subscribed.get("t1")!(screen()); }); assert.match(text(r.root), /Apply\? \(y\/N\)/);
  seen.y = 5_000; await drawnUntil("scrolled away: not read", () => !subscribed.size);
  seen.y = 100; await drawnUntil("and back", () => subscribed.size === 1);
  await r.props({ ran: { code: 3, ms: 900, at: new Date().toISOString() } });
  assert.match(text(r.root), /Apply\? \(y\/N\)/, "its last picture stays"); assert.match(text(r.root), /exit code 3/); assert.ok(button(r, /^Run again$/));
  await act(async () => { subscribed.get("t1")!(screen({ set: [[0, [{ t: "Not applied" }]]] })); }); assert.match(text(r.root), /Not applied/, "the last screen");
  await drawnUntil("read once more, then nothing", () => !subscribed.size); assert.match(text(r.root), /Not applied/);
});

test("a command that ended while its card was off screen: the end never stands under a picture that misses it", async t => {
  const ran = { code: 1, ms: 900, at: new Date().toISOString() }, away = async (terminal: string) => {
    seen.y = 100; const r = await draw(t, { running: { ...running, terminal } }) as Rendered & { props(p: object): Promise<void> };
    await act(async () => { subscribed.get(terminal)!(screen()); }); seen.y = 5_000; await drawnUntil("away", () => !subscribed.has(terminal));
    await r.props({ ran }); assert.ok(!subscribed.has(terminal), "off screen: not read"); seen.y = 100; await drawnUntil("back on screen", () => subscribed.has(terminal)); return r;
  };
  t.after(() => { seen.y = 100; });
  const r = await away("t21"); await act(async () => { subscribed.get("t21")!(screen({ set: [[0, [{ t: "All applied" }]]] })); });
  await drawnUntil("read once", () => !subscribed.has("t21")); assert.match(text(r.root), /All applied/); assert.doesNotMatch(text(r.root), /Apply\?/);
  const gone = await away("t22"); await drawnUntil("its terminal is gone", () => !subscribed.has("t22")); assert.doesNotMatch(text(gone.root), /Apply\?/); assert.match(text(gone.root), /exit code 1/);
});

test("the card says it asks, in place of Running, and Running again once it goes on", async t => {
  const r = await draw(t, { running: { ...running, asks: true } }) as Rendered & { props(p: object): Promise<void> };
  assert.match(text(r.root), /It asks you something/); assert.doesNotMatch(text(r.root), /Running,/);
  await r.props({ running }); assert.match(text(r.root), /Running,/); assert.doesNotMatch(text(r.root), /It asks you something/);
});

test("after a sign-in ended the card shows how it ended and nothing the terminal showed from its address on", async t => {
  const url = "https://accounts.example.com/o/oauth2/auth?state=made-up", rows: ScreenEvent = { drop: 0, n: 3, set: [[0, [{ t: "Applying" }]], [1, [{ t: url, u: url }]], [2, [{ t: "Code: 4/made-up" }]]], cursor: [2, 15], site: url, code: null, back: null, keep: 1, sign: true };
  native.rpc.reply = answers;
  const ran = { code: 3, ms: 900, at: new Date().toISOString() };
  for (const [command, terminal, stays] of [["make release", "s1", true], ["gcloud auth login", "s2", false]] as const) {
    const r = await draw(t, { command, running: { ...running, terminal } }) as Rendered & { props(p: object): Promise<void> };
    await act(async () => { subscribed.get(terminal)!(rows); }); assert.match(text(r.root), /4\/made-up/);
    await r.props({ command, ran }); assert.doesNotMatch(text(r.root), /4\/made-up|accounts\.example/); assert.equal(/Applying/.test(text(r.root)), stays); assert.match(text(r.root), /exit code 3/);
  }
  // Its address scrolled away while no card was open: the new picture says nothing of it, and the card still knows.
  const again = await draw(t, { command: "make release", running: { ...running, terminal: "s3" } }) as Rendered & { props(p: object): Promise<void> };
  await act(async () => { subscribed.get("s3")!(rows); }); await act(async () => { subscribed.get("s3")!(screen({ set: [[0, [{ t: "Code: 4/made-up" }]]] })); });
  await again.props({ command: "make release", ran }); assert.doesNotMatch(text(again.root), /4\/made-up/);
});

test("a link the command printed is pressed with its event, so Cmd-click still opens the browser", async t => {
  const seam = await import("../client/pr-link-seam"), pressed: unknown[][] = [], click = { metaKey: true }, url = "https://github.com/example/app/pull/142";
  seam.bindPrLinkSeam(() => null, (() => null) as never, () => ({}), (to, _browser, e) => { pressed.push([to, e]); }); t.after(() => seam.bindPrLinkSeam(() => null, (() => null) as never, () => ({}), (_to, browser) => browser()));
  const r = await draw(t, { running: { ...running, terminal: "l1" } });
  await act(async () => { subscribed.get("l1")!(screen({ set: [[0, [{ t: url, u: url }]]] })); });
  await act(async () => { r.root.findAll(n => n.type === "Text" && n.props.accessibilityHint === url)[0]!.props.onPress(click); });
  assert.deepEqual(pressed, [[url, click]]);
});

test("Stop asks the worker, an older worker's app presses Ctrl+C itself, and the second tap of a double tap on Run does neither", async t => {
  const now = performance.now; let clock = now.call(performance); performance.now = () => clock; t.after(() => { performance.now = now; });
  const stops = () => native.rpcCalls.filter(c => c.input.stop).map(c => [c.name, c.input.command]);
  native.rpc.reply = answers;
  const r = await draw(t, { running }), stop = () => act(async () => { button(r, /^Stop$/)!.props.onPress(); }); typed.length = 0;
  clock += 200; await stop(); assert.deepEqual([stops(), typed], [[], []]);
  clock += 1_000; await stop(); assert.deepEqual([stops(), typed], [[["follow.command-run", "make deploy"]], []], "the worker presses Ctrl+C, so it knows who stopped it");
  native.rpc.reply = () => { throw new Error("Unrecognized key: stop"); }; await stop(); assert.deepEqual(typed, ["\x03"]);
  native.rpc.reply = answers;
});

test("the terminal's text is as large as the command over it, whatever Paseo's Code size is", async t => {
  const { TypeScaleRoot } = await import("../client/type-scale"); noteLastKnownHost(HOST); native.rpc.reply = answers;
  for (const code of [9, 12, 20]) {
    let r!: Rendered; const el = createElement(TypeScaleRoot, { theme: { fontSize: { ui: 14, content: 14, code } } as never }, createElement(CommandRow, { command: "make deploy", workspaceId: "ws-1", theme, compact: false, running: { ...running, asks: true, terminal: `size-${code}` } }));
    await act(async () => { r = create(el, { createNodeMock: () => ({ measureInWindow: (f: (...n: number[]) => void) => f(0, 10, 640, 480), focus() {}, scrollToEnd() {} }) }); }); t.after(() => act(async () => { r.unmount(); }));
    await act(async () => { subscribed.get(`size-${code}`)!(screen()); });
    const size = (words: RegExp) => { const n = r.root.findAll((n: TestNode) => n.type === "Text" && words.test(text(n))).at(-1)!; return Object.assign({}, ...[n.props.style].flat(3)).fontSize as number; };
    assert.deepEqual([size(/Apply/), size(/^Press the terminal/)], [size(/^make deploy$/), size(/^make deploy$/)], `Code size ${code}`);
  }
});

test("one-frame-for-a-command: the command, its terminal, and one bar with the state and the buttons; the keyboard's line only when it helps", async t => {
  native.rpc.reply = answers; const r = await draw(t, { running: { ...running, terminal: "f1" } }) as Rendered & { props(p: object): Promise<void> };
  await act(async () => { subscribed.get("f1")!(screen({ n: 3, set: [[0, [{ t: "dev-box:acme-app$ make deploy" }]], [1, [{ t: "Reading" }]], [2, []]], cursor: [2, 0] })); });
  const said = () => text(r.root), order = (...words: string[]) => { const at = words.map(w => said().indexOf(w)); assert.ok(at.every((n, i) => n >= 0 && (!i || n > at[i - 1]!)), `${words.join(" < ")} in ${said()}`); };
  order("make deploy", "Reading", "Running,", "Open in terminal", "Stop"); assert.equal(said().match(/make deploy/g)!.length, 1, "the typed command isn't drawn a second time");
  assert.doesNotMatch(said(), /Press the terminal|to leave/, "it runs and asks nothing");
  await r.props({ running: { ...running, terminal: "f1", asks: true } }); order("Reading", "It asks you something", "Press the terminal to type", "Stop");
  const frames = r.root.findAll((n: TestNode) => n.type === "View" && Object.assign({}, ...[n.props.style].flat(3)).borderWidth === 1); assert.equal(frames.length, 1, "one frame");
});

test("one-frame-for-a-command: the terminal is as high as its rows, up to a limit, and never shrinks while the command runs", async t => {
  native.rpc.reply = answers; const r = await draw(t, { running: { ...running, terminal: "f2" } }) as Rendered & { props(p: object): Promise<void> }; await act(async () => { subscribed.get("f2")!(screen()); });
  const box = () => r.root.findAll((n: TestNode) => typeof n.props.onContentSizeChange === "function")[0]!, high = () => Object.assign({}, ...[box().props.style].flat(3)).height as number, rows = (h: number) => act(async () => { box().props.onContentSizeChange(300, h); });
  await rows(34); const least = high(); await rows(200); assert.equal(high(), 200); await rows(34); assert.equal(high(), 200, "cleared, and still as high"); { const press = box().findAll((n: TestNode) => n.type === "Pressable" && n.props.focusable === false)[0]!; assert.equal(Object.assign({}, ...[press.props.style].flat(3)).minHeight, 200, "a press under the last row takes the keyboard too"); } await rows(5_000); const most = high(); assert.ok(least > 34 && most > 200 && most < 400);
  await r.props({ ran: { code: 1, ms: 40, at: running.at } }); await rows(70); assert.equal(high(), 70, "ended: only what is left");
});

test("the typed command is left out only where the first row is a prompt with exactly that command", () => {
  const rows = (...l: string[]) => l.map(t => [{ t }]);
  assert.equal(echoRows(rows("dev-box:app$ make deploy", "Reading"), "make deploy"), 1); assert.equal(echoRows(rows("dev-box:app$ make de", "ploy", "Reading"), "make deploy"), 2, "wrapped"); assert.equal(echoRows(rows("~/app \u276f make deploy"), "make deploy"), 1);
  assert.equal(echoRows(rows("$ echo $HOME > a"), "echo $HOME > a"), 1);
  for (const l of [["Reading cmake deploy"], ["make deploy"], ["app$ make deploy --all"], ["app$ make de"], ["Reading", "app$ make deploy"], []]) assert.equal(echoRows(rows(...l), "make deploy"), 0, l.join("|"));
  for (const l of [["app$ make de", "", "ploy"], ["Build failed > make deploy"], ["Error: no build > make deploy"]]) assert.equal(echoRows(rows(...l), "make deploy"), 0, `output, not the typed command: ${l.join("|")}`);
  assert.equal(echoRows(rows("dana@dev-box acme %  make deploy"), "make deploy"), 1, "a prompt with a space in it");
});

test("a sign-in in the browser says it waits for that; a question in the terminal says it asks", async t => {
  native.rpc.reply = answers; const r = await draw(t, { running: { ...running, terminal: "f3", asks: true } }), show = (rows: string[], over: Partial<ScreenEvent>) => act(async () => { subscribed.get("f3")!(screen({ n: rows.length, set: rows.map((t, i) => [i, [{ t }]]), cursor: [rows.length - 1, rows.at(-1)!.length], site: "https://login.example.com/device", sign: true, ...over })); });
  await show(["Your one-time code: WXYZ-2345", "Waiting for the sign-in...", ""], { code: "WXYZ-2345" }); assert.match(text(r.root), /Waiting for your sign-in/); assert.doesNotMatch(text(r.root), /It asks|Press the terminal/); assert.ok(button(r, /^Copy code and open login\.example\.com$/));
  for (const rows of [["Open the page", "Enter the code: "], ["Signed in.", "Pick a project:", ""], ["Signed in.", "Press Enter to continue...", ""], ["Signed in.", "? Pick a project", "  shop", "  menu", ""], ["Signed in.", "Pick a project", "  shop", "  menu", ""]]) { await show(rows, {}); assert.match(text(r.root), /It asks you something/, rows.join("|")); assert.match(text(r.root), /Press the terminal to type/); assert.doesNotMatch(text(r.root), /Waiting for your/); }
  const url = "https://login.example.com/device"; await act(async () => { subscribed.get("f3")!(screen({ n: 3, set: [[0, [{ t: "Your one-time code: WXYZ-2345" }]], [1, [{ t: "Open " }, { t: url, u: url }]], [2, []]], cursor: [2, 0], site: url, sign: true })); }); assert.match(text(r.root), /Waiting for your sign-in/, "the page to open is the last thing said");
});

test("on a phone the main button fills its own row, over the quiet ones", async t => {
  native.rpc.reply = answers; const r = await draw(t, { compact: true }), said = text(r.root); assert.ok(said.indexOf("Run", said.indexOf("dev-box")) < said.indexOf("Open in terminal"));
  const style = (n: TestNode) => Object.assign({}, ...[typeof n.props.style === "function" ? (n.props.style as (s: object) => object)({ pressed: false }) : n.props.style].flat(3)) as { flexBasis?: unknown };
  let n: TestNode | null = button(r, /^Run/)! as TestNode; while (n && style(n).flexBasis !== "100%") n = (n as TestNode & { parent: TestNode | null }).parent; assert.ok(n && /Run/.test(text(n)) && !/Open in terminal/.test(text(n)));
});

test("the open button names the real https host and opens the whole address; no address, no button", async t => {
  const r = await draw(t, { running }), url = "https://accounts.example.com/auth?state=made-up";
  assert.ok(!button(r, /^Open accounts/)); await act(async () => { subscribed.get("t1")!(screen({ site: url })); }); assert.ok(button(r, /^Open accounts\.example\.com$/));
  await act(async () => { subscribed.get("t1")!(screen({ site: url, code: "7F3K-92QX" })); }); assert.ok(button(r, /accounts\.example\.com/) && !button(r, /^Open accounts/), "with a one-time code it copies that first");
  await act(async () => { subscribed.get("t1")!(screen({ site: null })); }); assert.ok(!button(r, /accounts/));
});

test("a command that is hard to undo has the red outline and says why; another host's workspace has no Run", async t => {
  const r = await draw(t, { command: "git push --force origin points" }); assert.match(text(r.root), /git/);
  const card = await readFile(new URL("../client/command-row.tsx", import.meta.url), "utf8"); assert.match(card, /kind=\{risks\.length \? "risk" : "primary"\}/); assert.match(card, /const mayRun = canOpen && ownHost && hasTerminalFeed;/);
  assert.ok(button(r, /^Run$/));
});
