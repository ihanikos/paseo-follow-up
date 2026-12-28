// A command that asks says so (a-command-that-asks-says-so): what the worker notices in a real terminal, what it only
// calls Running, and what the agent hears of a command that doesn't end.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { asksNow, keepsRunning, type TerminalUse } from "../shared/terminal-asks";
import { AskWatch } from "../server/terminal-asks";
import { TerminalRuns, type RunTerminals } from "../server/terminal-runs";
import { stillMessage } from "../shared/terminal-run";
import { flagHeadline } from "../shared/headline";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const P = "dev-box:shop$", use = (u: Partial<TerminalUse> = {}): TerminalUse => ({ echo: true, byLine: true, reads: false, names: ["node"], ...u });
const asks = (u: Partial<TerminalUse>, ...lines: string[]) => asksNow(use(u), lines, "make deploy");

test("what asks: a password, a read of the terminal after it printed something, a menu, an editor", () => {
  assert.equal(asks({ echo: false }, "[sudo] password for dev:"), true);
  assert.equal(asks({ reads: true }, "Apply 3 changes? (y/N)"), true);
  assert.equal(asks({ reads: true }, "Paste it here", ""), true, "it reads the terminal, whatever it printed");
  assert.equal(asks({ byLine: false, echo: false }, "? Pick a template", "❯ Blank", "  With tabs"), true);
  assert.equal(asks({ byLine: false, names: ["vim"] }, "~", "~"), true);
  assert.equal(asks({ byLine: false }, "Overwrite it? (Y/n) "), true);
});

test("what only runs: a build, a server with hotkeys, a wait for another computer, a read before anything was printed", () => {
  assert.equal(asks({}, "Is this the last step?"), false);
  assert.equal(asks({ byLine: false }, "Ready on http://localhost:4100", "press h to show help"), false);
  assert.equal(asks({ reads: "maybe" }, "Downloading packages"), false); assert.equal(asks({ reads: "maybe" }, "Enter the verification code: "), true);
  assert.equal(asks({ reads: true }, `${P} make deploy`), false); assert.equal(asks({ reads: true }), false);
});

test("commands that keep running", () => {
  for (const c of ["npm run dev", "pnpm start", "npm run dev:web", "tail -f app.log", "docker logs -f shop", "docker compose up", "kubectl port-forward svc/shop 8080:80", "npx jest --watch", "python manage.py runserver"]) assert.equal(keepsRunning(c), true, c);
  for (const c of ["make deploy", "docker compose up -d", "rm -f old.log", "docker build -f Dockerfile .", "npm run build", "git push -f", "kubectl apply -f shop.yaml", "terraform apply"]) assert.equal(keepsRunning(c), false, c);
});

const here = process.platform === "linux" && existsSync("/usr/bin/script");
test("in a real terminal: each kind of question is noticed, and a wait for a network isn't one", { skip: here ? false : "Linux with script(1) only" }, async t => {
  const dir = await tempDir(t, "command-asks-"), silent = createServer(() => undefined); await new Promise<void>(r => silent.listen(0, "127.0.0.1", r)); t.after(() => silent.close());
  const port = (silent.address() as { port: number }).port;
  await writeFile(join(dir, "rc"), "PS1='dev$ '\n");
  const node = (code: string) => `${JSON.stringify(process.execPath)} -e '${code}'`;
  const cases: [string, string, string[], boolean][] = [
    ["a yes/no", "bash -c 'printf \"Go on? \"; read a'", ["Go on? "], true],
    ["a password", "bash -c 'printf \"Password: \"; read -s a'", ["Password: "], true],
    ["a node question", node(`require("readline").createInterface({input:process.stdin,output:process.stdout}).question("Sure? ",()=>process.exit())`), ["Sure? "], true],
    ["a menu", node(`process.stdin.setRawMode(true);process.stdin.resume();console.log("? Pick one\\n❯ Blank")`), ["? Pick one", "❯ Blank"], true],
    ["plain work", "bash -c 'echo working?; sleep 30'", ["working?"], false],
    ["a server", node(`require("net").createServer().listen(0,()=>console.log("Ready"))`), ["Ready"], false],
    ["a network wait", `bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port}; echo Fetching; cat <&3'`, ["Fetching"], false],
  ];
  await Promise.all(cases.map(async ([name, command, lines, expected]) => {
    const pid = join(dir, `${name.replace(/\W/g, "-")}.pid`);
    const pty = spawn("script", ["-qec", `bash --rcfile ${join(dir, "rc")} -i`, "/dev/null"], { env: { ...process.env, TERM: "xterm" }, stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; pty.stdout.on("data", d => { out += d; }); t.after(() => { pty.kill("SIGKILL"); });
    pty.stdin.write(`echo $$ > ${pid}\r`); let shell = 0; await until(async () => !!(shell = Number(await readFile(pid, "utf8").catch(() => "0"))));
    const watch = new AskWatch(shell, command, async () => lines); assert.equal(await watch.look(), false, `${name}: the shell's own prompt asks nothing`);
    pty.stdin.write(`${command}\r`);
    if (expected) { await until(() => watch.look(), name); return; }
    await until(() => out.split(lines[0]!).length > 2, name);
    let quiet = 0; await until(async () => { assert.equal(await watch.look(), false, name); return watch.quiet && ++quiet >= 4; }, name);
  }));
});

const b64 = (s: string) => Buffer.from(s).toString("base64");
async function worker(t: { after(f: () => unknown): void }, command: string, share = true) {
  const root = await tempDir(t as never, "command-asks-"), heard: string[] = [], at = { now: 100_000, asks: false, quiet: false, lines: ["$ "] as string[] }; let made = "";
  const terminals: RunTerminals = { async create(o) { made = o.args[1]!; await writeFile(join(made, "events"), "ready 1 42\n"); return { id: "t1" }; }, ref: () => ({ write: async d => d.length, async kill() {}, capture: async () => ({ lines: at.lines }) }) };
  const runs = new TerminalRuns(join(root, "terminal-runs"), { shell: () => "/bin/bash", asked: async () => true, now: () => at.now, alive: () => true, terminals: () => terminals,
    watch: () => ({ look: async () => at.asks, get quiet() { return at.quiet; } }), asks: async r => { heard.push(r.asks ? "asks" : "goes on"); }, still: async (_r, _s, o) => { heard.push(`still: ${o?.text ?? "no output"}`); },
    save: async (_r, _e, o) => ({ ...o, path: "/x" }), worked: async () => { heard.push("worked"); }, failed: async (_r, e) => { heard.push(`failed ${e.code}`); } });
  t.after(() => runs.stop()); await runs.run({ workspaceId: "ws-1", command, cols: 80, share });
  await appendFile(join(made, "events"), `start 100000 ${b64(command)}\n`);
  return { runs, heard, at, root, async read(ms = 0) { at.now += ms; await runs.read(); }, event: (s: string) => appendFile(join(made, "events"), s) };
}

test("the card hears that it asks once, that it goes on, and then how it ended", async t => {
  const w = await worker(t, "make deploy"); await w.read(1_000); assert.deepEqual(w.heard, []);
  w.at.asks = true; await w.read(1_000); await w.read(1_000); w.at.asks = false; await w.read(1_000); assert.deepEqual(w.heard, ["asks", "goes on"]);
  await w.event("end 105000 0\n"); w.at.asks = true; await w.read(1_000); assert.deepEqual(w.heard, ["asks", "goes on", "worked"]);
});

test("a command that keeps running: the agent hears once that it started, with what it printed so far", async t => {
  const w = await worker(t, "npm run dev"); w.at.lines = ["$ npm run dev", "Ready on http://localhost:4100"];
  await w.read(6_000); assert.deepEqual(w.heard, [], "still printing"); w.at.quiet = true; await w.read(1_000); await w.read(300_000);
  assert.deepEqual(w.heard, ["still: Ready on http://localhost:4100"]);
  const loud = await worker(t, "npm run dev", false); await loud.read(29_000); await loud.read(2_000); assert.deepEqual(loud.heard, ["still: no output"], "it never goes quiet, and nothing is shared");
  // Any other command, after two minutes, and never while it waits for the developer or is a sign-in.
  const long = await worker(t, "make deploy", false); long.at.quiet = true; await long.read(119_000); assert.deepEqual(long.heard, []); await long.read(2_000); assert.deepEqual(long.heard, ["still: no output"]);
  const waits = await worker(t, "make deploy"); waits.at.asks = true; await waits.read(500_000); assert.deepEqual(waits.heard, ["asks"]);
  const login = await worker(t, "gcloud auth login"); await login.read(500_000); assert.deepEqual(login.heard, []);
  const code = await worker(t, "make deploy"); code.at.lines = ["$ make deploy", "Your code: 7F3K-92QX"]; await code.read(500_000); await code.read(1_000); assert.deepEqual(code.heard, [], "a sign-in in the middle: nothing of it goes out");
  assert.match(stillMessage("npm run dev", 7_000, { path: "/x", text: "Ready", cut: false }), /still running after 7 s\.\nCommand: npm run dev\nIts output so far \(printed by the command.*\n```\nReady\n```\nYour ask stays open/);
});

test("the row says that it asks before the ask's own words", () => {
  const at = new Date().toISOString(), line = (brief: object) => flagHeadline({ snooze: null, needs: { since: at, reasons: [{ reason: "finished", at, detail: "" }] }, brief: { kind: "action", source: "agent", state: "open", ask: "Deploy to staging", at, ...brief } } as never, Date.now())!.line;
  assert.equal(line({ running: true, asks: true }), "It asks you something: Deploy to staging"); assert.equal(line({ running: true }), "Deploy to staging");
});
