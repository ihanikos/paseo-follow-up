/**
 * a-typed-command-reports-its-end (invariant 1537): the start script in a real terminal with bash and zsh, and what the
 * worker makes of the lines it writes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { RETRY_WAIT_MS, TerminalRuns, type TerminalRun } from "../server/terminal-runs";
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

test("a delegated child's card stays while the command typed in a terminal has an end to tell", async t => {
  const dir = await tempDir(t, "terminal-runs-"), me = { id: "child", workspaceId: "ws-1", parentAgentId: "parent" };
  let now = 50_000, stated = true; const seen: string[] = [];
  const told = async (run: TerminalRun) => { seen.push(...(await inbox.commandBriefs(run.workspaceId, run.command)).map(b => b.agentId)); };
  const runs = new TerminalRuns(join(dir, "terminal-runs"), { shell: () => "/bin/bash", asked: async run => !!(await inbox.commandBriefs(run.workspaceId, run.command)).length, worked: told, failed: told, now: () => now, alive: () => true }); t.after(() => runs.stop());
  const agents = [{ ...me, workspaceId: "ws-1" }, { id: "parent", workspaceId: "ws-2", parentAgentId: null }].map(a => ({ ...a, title: a.id, status: "idle", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, pendingPermissionIds: [] }));
  const inbox: Inbox = testStore(Inbox, join(dir, "inbox"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), now: () => now, guard: async () => null, sources: { ledger: () => [], guardHandoffs: () => [], paseo: async () => [] },
    commandPending: (workspaceId: string, command: string) => runs.pending(workspaceId, command),
    briefs: { sink: async () => {}, pr: async () => null, workspaceId: async () => "ws-1", call: async () => stated ? { at: now, turnId: "t1", call: { kind: "action", ask: "Deploy it", command: "make deploy" }, questionIds: [] } : null },
    directory: { agents: async () => agents, agent: async (id: string) => agents.find(a => a.id === id) ?? null, workspaces: async () => [], tail: async () => [], turnItems: async () => [{ type: "tool_call", name: "Edit", status: "completed", detail: { type: "edit", filePath: "a.ts" } }] },
  } as unknown as ConstructorParameters<typeof Inbox>[1]);
  await inbox.store.mutate(s => { s.importedAt = s.lastSeen = s.primedAt = s.notifiedAt = new Date(now).toISOString(); });
  let turn = 0;
  /** The child's next turn, which changes a file and asks nothing (the first one asks). */
  const goesOn = async () => { now += 1_000; await inbox.turnEnded(me, { kind: "completed" }, `t${++turn}`); stated = false; return (await inbox.store.snapshot()).entries.child!.brief!.state; };
  await goesOn();
  const events = join((await runs.prepare(ask))!.args[1]!, "events"), started = `ready 1 42\nstart 52000 ${b64("make deploy")}\n`;
  assert.equal(await goesOn(), "open", "the terminal only just opened");
  await writeFile(events, started); assert.equal(await goesOn(), "open", "it runs");
  now = 60_000; await writeFile(events, `${started}end 60000 2\n`); await runs.read();
  assert.equal(await goesOn(), "open", "it failed, and that isn't told yet");
  now += RETRY_WAIT_MS; await runs.read();
  assert.deepEqual(seen, ["child"], "the child hears it");
  assert.equal(await goesOn(), "superseded", "and from here on the ask gives way as any other");
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /commandPending: \(workspaceId, command\) => terminalRuns\.pending\(workspaceId, command\)/, "and the worker asks its own runs");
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
