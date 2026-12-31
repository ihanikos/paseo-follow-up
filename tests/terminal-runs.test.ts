/**
 * a-typed-command-reports-its-end (invariant 1537): the start script in a real terminal with bash and zsh, and what the
 * worker makes of the lines it writes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { RETRY_WAIT_MS, STARTED_WITHIN_MS, TerminalRuns, type TerminalRun } from "../server/terminal-runs";
import { changedNote, failedMessage, isTheCommand, terminalEnds, terminalEvents, took, workedNote, type TerminalEnd } from "../shared/terminal-run";
import { messageSender } from "../shared/message-sender";
import { Inbox } from "../server/inbox";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const end = (over: Partial<TerminalEnd> = {}): TerminalEnd => ({ command: "make deploy", startedAt: 1_000, endedAt: 13_000, code: 0, ...over });

test("an edited command is still the ask's; anything else typed there is not", () => {
  const asked = "npm run db:migrate -- --env staging";
  assert.ok(isTheCommand(asked, `${asked} --slow`));
  assert.ok(isTheCommand("make deploy", "sudo make deploy"));
  assert.ok(isTheCommand("make deploy", "REGION=eu make deploy"));
  assert.ok(!isTheCommand(asked, "npm run lint"));
  assert.ok(!isTheCommand("gcloud auth login", "gcloud auth list"));
  assert.ok(!isTheCommand("make deploy", "git status"));
});

test("the lines the shell writes become runs, and a half-written one is left for the next look", () => {
  const text = `ready 5 42\nstart 1000 ${b64("make deploy")}\nend 13000 2\nstart 20000 ${b64("make deploy")}\nend 21`;
  assert.deepEqual(terminalEnds(terminalEvents(text)), [end({ code: 2 })]);
  assert.deepEqual(terminalEvents("nonsense\nend x y\n"), []);
});

test("the agent hears what ran and how long it took, and never a word that may be a secret", () => {
  assert.equal(workedNote("make deploy", end()), "The command ran in a terminal and worked (exit code 0, 12 s).");
  assert.match(workedNote("make deploy", end({ command: "make deploy REGION=eu" })), /changed it before running it: make deploy REGION=eu$/);
  for (const secret of ["--token abc", "KEY=a8Jq2LmN0pXz7RtY4wVb", "--password=hunter"]) {
    const note = changedNote("make deploy", `make deploy ${secret}`)!;
    assert.match(note, /may hold a secret/); assert.ok(!note.includes(secret));
  }
  const failed = failedMessage("make deploy", end({ code: 130 }));
  assert.match(failed, /exit code 130 \(stopped with Ctrl\+C\) after 12 s/); assert.match(failed, /still open/);
  assert.equal(messageSender(failed).kind, "follow-up", "never the developer's own words");
  assert.deepEqual([400, 60_000, 245_000, 3_780_000].map(took), ["0 s", "1 min", "4 min 5 s", "1 h 3 min"]);
});

function harness(dir: string, shell: string, over: { asked?: () => boolean; now?: () => number; alive?: (pid: number) => boolean } = {}) {
  const heard: string[] = [];
  const say = (what: string) => async (run: TerminalRun, e: TerminalEnd) => { heard.push(`${what} ${e.code} ${e.command}`); };
  const runs = new TerminalRuns(dir, { shell: () => shell, asked: async () => over.asked?.() ?? true, worked: say("worked"), failed: say("failed"), ...(over.now ? { now: over.now } : {}), ...(over.alive ? { alive: over.alive } : {}) });
  return { runs, heard };
}
const ask = { workspaceId: "ws-1", command: "make deploy" };

test("a failure is told once, only when the command wasn't run again; a success settles it and the folder goes", async t => {
  const dir = join(await tempDir(t, "terminal-runs-"), "terminal-runs"); let now = 50_000;
  const { runs, heard } = harness(dir, "/bin/bash", { now: () => now, alive: () => true });
  t.after(() => runs.stop());
  const start = (await runs.prepare(ask))!; const events = join(start.args[1], "events");
  assert.equal((await stat(start.args[1])).mode & 0o777, 0o700); assert.equal((await stat(events)).mode & 0o777, 0o600);
  const fail = `ready 1 42\nstart 40000 ${b64("make deploy")}\nend 50000 2\n`;
  await writeFile(events, fail);
  await runs.read(); assert.deepEqual(heard, [], "the developer may be fixing it");
  await writeFile(events, `${fail}start 52000 ${b64("make deploy")}\n`); now += RETRY_WAIT_MS;
  await runs.read(); assert.deepEqual(heard, [], "it runs again");
  await writeFile(events, `${fail}start 52000 ${b64("make deploy")}\nend 60000 3\n`); now = 60_000 + RETRY_WAIT_MS;
  await runs.read(); await runs.read(); assert.deepEqual(heard, ["failed 3 make deploy"], "once, the newest");
  // A reload picks the run up and says nothing twice.
  await runs.stop();
  const next = harness(dir, "/bin/bash", { now: () => now, alive: () => true }); t.after(() => next.runs.stop());
  await next.runs.restore(); await next.runs.read(); assert.deepEqual(next.heard, []);
  await writeFile(events, `${await readFile(events, "utf8")}start 90000 ${b64("make deploy")}\nend 91000 0\n`);
  await next.runs.read(); assert.deepEqual(next.heard, ["worked 0 make deploy"]);
  assert.ok(!existsSync(start.args[1])); assert.equal(next.runs.open, 0, "nothing is read any more");
});

const CHILD = { id: "child", workspaceId: "ws-1", parentAgentId: "parent" };
/** The real Inbox with delegated children whose turns change a file, and state the command as their ask while `stated`. */
async function childInbox(dir: string, o: { runs: () => TerminalRuns; now: () => number; stated: () => boolean }): Promise<Inbox> {
  const agents = [CHILD, { ...CHILD, id: "second" }, { id: "parent", workspaceId: "ws-2", parentAgentId: null }].map(a => ({ ...a, title: a.id, status: "idle", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, pendingPermissionIds: [] }));
  const inbox: Inbox = testStore(Inbox, join(dir, "inbox"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), now: o.now, guard: async () => null, sources: { ledger: () => [], guardHandoffs: () => [], paseo: async () => [] },
    commandPending: (workspaceId: string, command: string) => o.runs().pending(workspaceId, command),
    briefs: { sink: async () => {}, pr: async () => null, workspaceId: async () => "ws-1", call: async () => o.stated() ? { at: o.now(), turnId: "asks", call: { kind: "action", ask: "Deploy it", command: "make deploy" }, questionIds: [] } : null },
    directory: { agents: async () => agents, agent: async (id: string) => agents.find(a => a.id === id) ?? null, workspaces: async () => [], tail: async () => [], turnItems: async () => [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }] },
  } as unknown as ConstructorParameters<typeof Inbox>[1]);
  await inbox.store.mutate(s => { s.importedAt = s.lastSeen = s.primedAt = s.notifiedAt = new Date(o.now()).toISOString(); });
  return inbox;
}

test("a delegated child's card stays exactly while the asked command has an end to tell", async t => {
  const start = (at: number, command = "make deploy") => `start ${at} ${b64(command)}\n`, ready = "ready 1 42\n", failed = `${ready}${start(51_000)}end 52000 2\n`, other = "other 90000\n";
  /**
   * What the tab wrote (null: its file is gone), whether its first failure was told, and whether the card stays. `run`: a Run's tab, whose own card is no longer the open one, or is
   * (`shown`: it says Running). `beside`: other commands' terminals, and this one's in another workspace, are still to be used. */
  const cases: Record<string, { lines: string | null; told?: true; closed?: true; run?: { marked?: number; worked?: true }; beside?: true; shown?: true; stays: boolean }> = {
    "the terminal only just opened": { lines: "", stays: true },
    "not run yet": { lines: ready, stays: true },
    "another command ran first": { lines: `${ready}${start(51_000, "make lint")}end 52000 0\nother 53000\n`, stays: true },
    "another command ran first and nothing since": { lines: `${ready}${start(51_000, "make lint")}end 52000 0\n`, stays: true },
    "one with the same first word runs first": { lines: `${ready}${start(51_000, "make lint")}`, stays: true },
    "it runs": { lines: `${ready}${start(51_000)}`, stays: true },
    "it worked, not told yet": { lines: `${ready}${start(51_000)}end 52000 0\n`, stays: true },
    "it failed, not told yet": { lines: failed, stays: true },
    "it failed, not told yet, then another command": { lines: failed + other, stays: true },
    "it failed and that was told": { lines: failed, told: true, stays: false },
    "told, then another command": { lines: failed + other, told: true, stays: false },
    "told, then one with the same first word runs": { lines: failed + start(90_000, "make clean"), told: true, stays: false },
    "told, then one with the same first word ran": { lines: `${failed}${start(90_000, "make clean")}end 91000 0\n`, told: true, stays: false },
    "told, and other terminals wait": { lines: failed, told: true, beside: true, stays: false },
    "told, and it runs again": { lines: failed + start(90_000), told: true, stays: true },
    "told, and it failed again": { lines: `${failed}${start(90_000)}end 91000 2\n`, told: true, stays: true },
    "closed before it ran": { lines: ready, closed: true, stays: false },
    "closed while it ran": { lines: `${ready}${start(51_000)}`, closed: true, stays: false },
    "closed after it failed, not told yet": { lines: failed, closed: true, stays: true },
    "closed while it ran again, the failure not told": { lines: failed + start(53_000), closed: true, stays: false },
    "closed after that was told": { lines: failed, told: true, closed: true, stays: false },
    "a Run just typed": { lines: ready, run: { marked: 1 }, stays: true },
    "a Run whose start never came": { lines: ready, run: {}, stays: false },
    "a Run runs": { lines: `${ready}${start(51_000)}`, run: { marked: 1 }, stays: true },
    "a Run worked and that was told": { lines: `${ready}${start(51_000)}end 52000 0\n`, run: { worked: true }, stays: false },
    "a Run's file is gone while it ran: told at the next look": { lines: null, run: { marked: 1 }, stays: true },
    "the file of a terminal is gone": { lines: null, stays: false },
    "a Run failed and that was told, then another command": { lines: failed + other, told: true, run: {}, stays: false },
    "a Run's tab closed while it ran: told at the next look": { lines: `${ready}${start(51_000)}`, closed: true, run: { marked: 1 }, stays: true },
    "a Run's tab closed while it ran again, the failure not told": { lines: failed + start(53_000), closed: true, run: { marked: 1 }, stays: false },
    "the same, on the card that says Running": { lines: failed + start(53_000), closed: true, run: { marked: 1 }, shown: true, stays: false },
  };
  for (const [name, c] of Object.entries(cases)) for (const wrote of [false, true]) for (const restarted of c.run ? [true] : [false, true]) await t.test(`${name}${wrote ? ", the developer wrote to the child" : ""}${restarted ? ", after a worker restart" : ""}`, async t => {
    const dir = await tempDir(t, "terminal-runs-"), home = join(dir, "terminal-runs"), me = CHILD;
    let now = 50_000, stated = true, up = true; const heard: string[] = [];
    const open = () => { const h = harness(home, "/bin/bash", { now: () => now, alive: () => up }); t.after(() => h.runs.stop()); return h.runs; };
    let runs = open();
    const inbox = await childInbox(dir, { runs: () => runs, now: () => now, stated: () => stated });
    const entry = async () => (await inbox.store.snapshot()).entries.child!;
    await inbox.turnEnded(me, { kind: "completed" }, "asks"); stated = false;
    const asked = await entry();
    if (wrote) await inbox.apply([{ agentId: "child", event: { type: "message", from: "tom" }, brief: () => ({ type: "message", text: "How far along is it?" }) }]);
    await inbox.apply([{ agentId: "child", event: { type: "snooze", until: "next-event" } }]);
    const at = (await runs.prepare(ask))!.args[1]!, events = join(at, "events");
    if (c.shown) await inbox.commandIs("child", asked.brief!.id, { running: { terminal: "t9", at: asked.brief!.at } });
    if (c.told) { await writeFile(events, failed); now = 52_000 + RETRY_WAIT_MS; await runs.read(); }
    await (c.lines === null ? unlink(events) : writeFile(events, c.lines)); up = !c.closed;
    if (c.run) await writeFile(join(at, "run.json"), JSON.stringify({ ...JSON.parse(await readFile(join(at, "run.json"), "utf8")), terminal: "t9", at: now, ...c.run }));
    if (c.beside) for (const other of [{ ...ask, command: "make lint" }, { ...ask, workspaceId: "ws-2" }]) await runs.prepare(other);
    if (restarted) { await runs.stop(); runs = open(); void runs.restore(); }
    now += 1_000; await inbox.turnEnded(me, { kind: "completed" }, "t2");
    const after = await entry();
    heard.push(...(await inbox.commandBriefs("ws-1", "make deploy")).map(b => b.agentId));
    assert.deepEqual([after.brief!.id === asked.brief!.id && after.brief!.state === "open", heard], c.stays ? [true, ["child"]] : [false, []]);
    if (c.stays) assert.deepEqual([after.needs, after.snooze?.until], [asked.needs, "next-event"], "nothing on the row moves");
  });
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /commandPending: \(workspaceId, command\) => terminalRuns\.pending\(workspaceId, command\)/, "the worker asks its own runs");
});

/** The real Inbox and TerminalRuns together, as the worker wires them. `making`: waited for before a Run's terminal is there. */
async function runsOnCards(t: { after(done: () => unknown): void }, making: () => Promise<void> = async () => {}) {
  const dir = await tempDir(t as never, "terminal-runs-"), heard: string[] = []; let now = 50_000, stated = true, events = "";
  const open = (): TerminalRuns => {
    const asks = (run: TerminalRun) => inbox.commandBriefs(run.workspaceId, run.command);
    const made = new TerminalRuns(join(dir, "terminal-runs"), { shell: () => "/bin/bash", now: () => now, alive: () => true, failed: async () => {}, asked: async run => !!(await asks(run)).length,
      worked: async run => { heard.push(...(await asks(run)).map(b => b.agentId)); }, settled: async run => { await inbox.notRunning(run.terminal!); },
      started: async (run, at) => { for (const { agentId, brief } of await asks(run)) await inbox.commandIs(agentId, brief.id, { running: { terminal: run.terminal!, at: new Date(at).toISOString() } }); },
      terminals: () => ({ create: async (o: { args: string[] }) => { await making(); events = join(o.args[1]!, "events"); await writeFile(events, "ready 1 42\n"); return { id: "t1" }; }, ref: () => ({ write: async () => {}, kill: async () => {} }) }) as never });
    t.after(() => made.stop()); return made;
  };
  let runs = open(); const inbox = await childInbox(dir, { runs: () => runs, now: () => now, stated: () => stated });
  return { heard, runs: () => runs, restart: async () => { await runs.stop(); runs = open(); void runs.restore(); },
    turn: async (agent: typeof CHILD, asks: boolean) => { now += 1_000; stated = asks; await inbox.turnEnded(agent, { kind: "completed" }, asks ? "asks" : `t${now}`); return (await inbox.store.snapshot()).entries[agent.id]!.brief!.state; },
    shell: async (line: string) => { await writeFile(events, `${await readFile(events, "utf8")}${line}\n`); await runs.read(); } };
}

test("a Run tells every card that asks for its command, also one made while it ran", async t => {
  for (const restarted of [false, true]) for (const [name, asker] of [["the child asks again", CHILD], ["a second child asks the same", { ...CHILD, id: "second" }]] as const) await t.test(`${name}${restarted ? ", after a worker restart" : ""}`, async t => {
    const w = await runsOnCards(t);
    await w.turn(CHILD, true); await w.runs().run({ ...ask, cols: 80 });
    await w.shell(`start 51000 ${b64("make deploy")}`);
    await w.turn(asker, true);
    if (restarted) await w.restart();
    assert.equal(await w.turn(asker, false), "open");
    await w.shell("end 52000 0");
    assert.deepEqual(w.heard.sort(), [...new Set(["child", asker.id])]);
  });
});

test("a card stays while its Run starts, and gives way again when that start fails", async t => {
  for (const fails of [false, true]) await t.test(fails ? "it can't start" : "it starts", async t => {
    let go = () => {}; const made = new Promise<void>(done => { go = done; });
    const w = await runsOnCards(t, async () => { await made; if (fails) throw new Error("No terminal"); });
    await w.turn(CHILD, true);
    const press = w.runs().run({ ...ask, cols: 80 }).then(() => "typed", () => "failed");
    assert.equal(await w.turn(CHILD, false), "open", "its terminal is being made");
    go(); assert.equal(await press, fails ? "failed" : "typed");
    if (fails) return assert.equal(await w.turn(CHILD, false), "superseded");
    await w.shell(`start 51000 ${b64("make deploy")}`); await w.shell("end 52000 0");
    assert.deepEqual(w.heard, ["child"]);
  });
});

test("a Run that starts holds only the cards for its own command, in its own workspace", async t => {
  for (const other of [{ ...ask, command: "make lint" }, { ...ask, workspaceId: "ws-2" }]) await t.test(`${other.command} in ${other.workspaceId}`, async t => {
    let go = () => {}; const made = new Promise<void>(done => { go = done; });
    const w = await runsOnCards(t, () => made);
    await w.turn(CHILD, true);
    const press = w.runs().run({ ...other, cols: 80 });
    assert.equal(await w.turn(CHILD, false), "superseded");
    go(); await press;
  });
});

test("a command has an end to tell exactly when a look tells one: every state of its tab", async t => {
  const dir = await tempDir(t, "terminal-runs-"), start = (at: number) => `start ${at} ${b64("make deploy")}\n`; let n = 0;
  const ends = { "no end": [], "failed, told": [2], "failed": [2], "worked": [0], "stopped with Ctrl+C": [130], "failed twice, the first told": [2, 2], "failed and told, then worked": [2, 0] } as Record<string, number[]>;
  for (const run of [false, true]) for (const [name, codes] of Object.entries(ends)) for (const last of ["", "runs", "another command"]) for (const closed of [false, true]) for (const marked of run ? [false, "marked", "marked, not started in time"] : [false]) for (const halted of run && last === "runs" ? [false, true] : [false]) {
    const at = [run ? "a Run" : "a tab", name, last, closed && "closed", marked, halted && "halted"].filter(Boolean).join(", ");
    let now = 60_000, up = true; const told: string[] = [], say = (what: string) => async () => { told.push(what); };
    const home = join(dir, String(n++)), over = { shell: () => "/bin/bash", now: () => now, alive: () => up, asked: async () => true, worked: say("worked"), failed: say("failed"), stopped: say("stopped"), lost: say("lost"), watch: () => ({ look: async () => false, quiet: false }) };
    const first = new TerminalRuns(home, over), folder = (await first.prepare(ask))!.args[1]!, events = join(folder, "events"); await first.stop();
    let text = "ready 1 42\n"; codes.forEach((code, i) => { text += `${start(51_000 + i * 1_000)}end ${51_500 + i * 1_000} ${code}\n`; });
    text += last === "runs" ? start(59_000) : last ? "other 59000\n" : "";
    const save = async (more: object) => writeFile(join(folder, "run.json"), JSON.stringify({ ...ask, createdAt: 50_000, told: name.includes("told") ? 1 : 0, at: now, ...(run ? { terminal: "t1" } : {}), ...more }));
    await writeFile(events, text); await save({ ...(marked ? { marked: 1, at: marked === "marked" ? now : now - STARTED_WITHIN_MS } : {}), ...(halted ? { halted: 59_500 } : {}) });
    const runs = new TerminalRuns(home, over); await runs.restore(); up = !closed;
    const before = await readFile(join(folder, "run.json"), "utf8"), pending = await runs.pending(ask.workspaceId, ask.command);
    assert.equal(await readFile(join(folder, "run.json"), "utf8"), before, `${at}: asking changes nothing`);
    // What is left to happen without a new press: a typed command starts, a tab that was opened for it gets it, and what runs ends.
    if (!closed && (last === "runs" || marked === "marked" || !run && !codes.length)) await writeFile(events, `${text}${last === "runs" ? "" : start(61_000)}end 62000 2\n`);
    now += RETRY_WAIT_MS + 5_000; await runs.read(); await runs.read(); await runs.stop();
    assert.equal(pending, told.length > 0, `${at}: told ${told.join(", ") || "nothing"}`);
  }
  assert.ok(n > 100, `${n} states`);
});

test("a closed tab, or an ask that is gone, claims nothing", async t => {
  const dir = join(await tempDir(t, "terminal-runs-"), "terminal-runs"); let asked = true, up = true;
  const { runs, heard } = harness(dir, "/bin/zsh", { asked: () => asked, alive: () => up }); t.after(() => runs.stop());
  const one = (await runs.prepare(ask))!; await writeFile(join(one.args[1], "events"), `ready 1 42\nstart 2 ${b64("make deploy")}\n`);
  await runs.read(); assert.equal(runs.open, 1); up = false; await runs.read(); assert.equal(runs.open, 0);
  up = true; const two = (await runs.prepare(ask))!; asked = false;
  await writeFile(join(two.args[1], "events"), `ready 1 42\nstart 2 ${b64("make deploy")}\nend 3 0\n`);
  await runs.read(); assert.equal(runs.open, 0); assert.deepEqual(heard, []);
  assert.deepEqual((await readdir(dir)).filter(n => n !== "shell"), []);
});

test("a shell that can't report gets the plain terminal", async t => {
  const dir = join(await tempDir(t, "terminal-runs-"), "terminal-runs");
  for (const shell of ["/usr/bin/fish", "/bin/sh", ""]) assert.equal(await harness(dir, shell).runs.prepare(ask), null);
  assert.ok(!existsSync(dir), "and leaves nothing on disk");
});

/** A Mac's script(1) has no -c. */
const SCRIPT = process.platform === "linux" && existsSync("/usr/bin/script");
const shells = ["bash", "zsh"].map(name => ({ name, path: ["/bin", "/usr/bin"].map(d => join(d, name)).find(p => existsSync(p)) }));
for (const { name, path } of shells) test(`${name} in a real terminal: the developer's own start-up files, the exit code, and nothing else typed`, { skip: path && SCRIPT ? false : `${name} or Linux's script(1) isn't here` }, async t => {
  const root = await tempDir(t, "terminal-runs-"), home = join(root, "home"), dir = join(root, "terminal-runs"); await mkdir(home);
  // Start-up files that already hook the prompt and change $?.
  await writeFile(join(home, ".bashrc"), "PROMPT_COMMAND='true;false'\nmydeploy() { return \"$1\"; }\necho rc-ran > ~/rc\n");
  await writeFile(join(home, ".zshrc"), "autoload -Uz add-zsh-hook\nmine() { false }\nadd-zsh-hook precmd mine\nmydeploy() { return $1 }\necho rc-ran > ~/rc\n");
  const { runs, heard } = harness(dir, path!); t.after(() => runs.stop());
  const start = (await runs.prepare({ workspaceId: "ws-1", command: "mydeploy 0" }))!, events = join(start.args[1], "events");
  const env = { PATH: process.env.PATH, HOME: home, SHELL: path!, TERM: "xterm-256color" };
  const pty = spawn("script", ["-qec", [start.command, ...start.args].join(" "), "/dev/null"], { env, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => { pty.kill("SIGKILL"); });
  const read = () => readFile(events, "utf8").catch(() => "");
  await until(async () => (await read()).startsWith("ready "));
  assert.equal((await readFile(join(home, "rc"), "utf8")).trim(), "rc-ran");
  pty.stdin!.write("echo typed-something-private\rmydeploy 3\r");
  await until(async () => /\nend \d+ 3\n/.test(await read()));
  assert.ok(!(await read()).includes(b64("echo typed-something-private")), "only the asked program's lines are written");
  assert.match(await read(), /^other \d+$/m, "of anything else only when it was");
  assert.equal(terminalEvents(await read()).filter(e => e.kind === "start").length, 1);
  pty.stdin!.write("mydeploy 0\r");
  await until(async () => { await runs.read(); return heard.length > 0; });
  assert.deepEqual(heard, ["worked 0 mydeploy 0"]);
  // The folder is gone: the shell goes on without a word about it.
  pty.stdin!.write("mydeploy 0; echo still-here > ~/after\r");
  await until(() => existsSync(join(home, "after")));
  assert.ok(!existsSync(start.args[1]));
});

// only-the-line-that-ran-is-reported: bash knows a line only from its history, which may have kept it out.
const bash = shells[0]!.path, pty = bash && SCRIPT ? false : "bash or Linux's script(1) isn't here";
for (const [what, rc, unseen] of [["ignoreboth", "HISTCONTROL=ignoreboth", " mydeploy 5"], ["HISTIGNORE", "HISTIGNORE='*'", "echo private"], ["history off", "set +o history", "echo private"],
  ["a prompt that reads the history again", "HISTCONTROL=ignorespace:erasedups\nPROMPT_COMMAND='history -a; history -c; history -r;'", " echo private"]] as const) test(`bash with ${what}: a line it doesn't know is never told as the asked one, and Run's own still is`, { skip: pty }, async t => {
  const root = await tempDir(t, "terminal-runs-"), home = join(root, "home"), dir = join(root, "terminal-runs"); await mkdir(home);
  await writeFile(join(home, ".bash_history"), "mydeploy old\n");
  await writeFile(join(home, ".bashrc"), `alias rm='rm -i' cat=false\n${rc}\nmydeploy() { return "$1"; }\n`);
  const { runs } = harness(dir, bash!); t.after(() => runs.stop());
  const start = (await runs.prepare({ workspaceId: "ws-1", command: "mydeploy 3" }))!, folder = start.args[1]!, events = join(folder, "events");
  const child = spawn("script", ["-qec", [start.command, ...start.args].join(" "), "/dev/null"], { env: { PATH: process.env.PATH, HOME: home, SHELL: bash!, TERM: "xterm-256color" }, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => { child.kill("SIGKILL"); });
  const all = async () => terminalEvents(await readFile(events, "utf8").catch(() => "")), told = async () => (await all()).map(e => e.kind === "start" ? e.command : e.kind === "end" ? e.code : e.kind);
  const type = async (line: string, n: number) => { child.stdin!.write(`${line}\r`); await until(async () => (await all()).length >= n); };
  await until(async () => (await all()).length === 1);
  // What Run does: the words are left for the shell, then typed.
  await writeFile(join(folder, "typed"), "mydeploy 3"); await type("mydeploy 3", 3);
  assert.deepEqual(await told(), ["ready", "mydeploy 3", 3]); assert.ok(!existsSync(join(folder, "typed")), "taken once");
  await type(unseen, 4); assert.deepEqual((await told()).slice(3), ["other"], "nobody can say what that was, so its exit code is nobody's");
  if (!/HISTIGNORE|off/.test(what)) { await type("mydeploy 3", 6); assert.deepEqual((await told()).slice(4), ["mydeploy 3", 3], "the same line again counts"); }
  assert.ok(!(await readFile(events, "utf8")).includes(b64("mydeploy old")));
});

test("the tab is named after the command, not after the start script", async t => {
  const dir = join(await tempDir(t, "terminal-runs-"), "terminal-runs"), { runs } = harness(dir, "/bin/bash"); t.after(() => runs.stop());
  const start = (await runs.prepare({ workspaceId: "ws-1", command: "REGION=eu make deploy --now" }))!;
  // A "shell" that only prints: what the script itself writes before it hands over.
  const out = (args: string[]) => execFileSync(start.command, args, { env: { ...process.env, SHELL: "/bin/echo" }, encoding: "utf8" });
  assert.equal(out(start.args), "\u001b]2;make deploy\u0007-i\n");
  assert.equal(out([...start.args.slice(0, 3), "a\u001b]0;b\u0007"]), "\u001b]2;a]0;b\u0007-i\n", "a name can't end the title early");
});
