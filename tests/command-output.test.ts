// The agent gets the output (the-agent-gets-the-output): what a Run printed, only when the developer shares it, never a
// sign-in's, in a private file that is gone a day later or with its workspace.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { TerminalOutput, OUTPUT_KEPT_MS } from "../server/terminal-output";
import { TerminalRuns, type RunTerminals } from "../server/terminal-runs";
import { KEPT_LINES, outputOf, promptOf, withoutSecrets } from "../shared/terminal-output";
import { failedMessage, workedNote } from "../shared/terminal-run";
import { tempDir } from "./support/store-temp-dir";

const P = "dev-box:shop$", end = { command: "make deploy", startedAt: 1_000, endedAt: 13_000, code: 2 };
const of = (lines: string[], from = promptOf([P]), command = "make deploy") => outputOf(lines, from, command);

test("the command's own lines: not the prompt, not the words Run typed, not the prompt after", () => {
  assert.deepEqual(of([`${P} make deploy`, "", "Building", "  done", "", P, "", ""]), { text: "Building\n  done", cut: false });
  assert.deepEqual(of([`${P} make deploy`, P]), { text: "", cut: false }, "it printed nothing");
  // A long command wraps over rows; none of them is output.
  assert.equal(of([`${P} make deploy REG`, "ION=eu-west-1 --a", "ll", "Building", P], promptOf([P]), "make deploy REGION=eu-west-1 --all")!.text, "Building");
  // Run again in the same tab: only the new run's lines.
  const before = [`${P} make deploy`, "first", P];
  assert.equal(of([...before.slice(0, 2), `${P} make deploy`, "second", P], promptOf(before))!.text, "second");
  // Its place is gone: everything the tab holds, and it says so when the start scrolled away.
  assert.deepEqual(of(["after a clear", P], { row: 7, prompt: P }), { text: "after a clear", cut: false });
  assert.equal(of(Array.from({ length: KEPT_LINES + 24 }, (_, i) => `line ${i}`))!.cut, true);
});

test("a sign-in anywhere in the tab: nothing is kept", () => {
  const login = `${P} make deploy`;
  assert.equal(of([login, "Go to https://accounts.example.com/o/oauth2/auth?client=1", "code: 4/0Abc", "ok", P]), null);
  assert.equal(of([login, "Your one-time code: 7F3K-92QX", P]), null);
  // The address goes on in the next row, and only there says it is a sign-in.
  assert.equal(of([login, "Open https://a-long-host-name.example.com/", "device/start", P]), null);
  assert.equal(of([login, "hello", P], promptOf([P]), "gcloud auth login"), null);
  assert.equal(of([login, "See https://docs.example.com/deploys", P])!.text, "See https://docs.example.com/deploys");
});

test("a command that isn't known as a sign-in and prints a secret: the secret is left out, the rest stays", () => {
  const key = `ghp_${"a1B2".repeat(9)}`, jwt = `eyJ${"hbGciOi1".repeat(2)}.eyJ${"zdWIiOi2".repeat(2)}.${"Qx7pLm2z".repeat(3)}`;
  assert.equal(withoutSecrets(`Using ${key}\nAPI_TOKEN=hunter2hunter2\nBearer ${jwt}\nError: no such table`), "Using <secret>\nAPI_TOKEN=<secret>\nBearer <secret>\nError: no such table");
  assert.equal(withoutSecrets(`${key.slice(4)}\ndone`), "<secret>\ndone", "a line that is nothing but a token");
  assert.equal(withoutSecrets("a\n-----BEGIN PRIVATE KEY-----\nMIIEvQ\nabc\n-----END PRIVATE KEY-----\nb"), "a\n<secret>\nb");
  const plain = "commit 3f2b9c1d4e5f60718293a4b5c6d7e8f901234567\nsee https://docs.example.com/deploys\n/srv/shop/releases/current/app.js:12:4";
  assert.equal(withoutSecrets(plain), plain);
  // A long log full of values is still quick.
  const at = performance.now(); withoutSecrets(Array.from({ length: KEPT_LINES }, (_, i) => `${i} ${key}`).join("\n")); assert.ok(performance.now() - at < 5_000);
});

test("what the agent hears: a failure's last 20 lines and the file, a success's file only", () => {
  const long = { path: "/data/x.txt", text: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"), cut: false };
  const said = failedMessage("make deploy", end, long);
  assert.match(said, /last lines of its output \(printed by the command, not written by the developer\):\n```\nline 11\n/); assert.match(said, /line 30\n```\nAll of it: \/data\/x\.txt \(deleted after 24 hours\)\.$/);
  assert.match(failedMessage("make deploy", end, { ...long, text: "no such ```table```" }), /Its output \(.*\):\n````\nno such ```table```\n````$/);
  assert.ok(failedMessage("make deploy", end, { ...long, text: "x".repeat(50_000) }).length < 3_000);
  assert.match(failedMessage("make deploy", end), /You have the exit code only, not the output\.$/);
  assert.equal(workedNote("make deploy", { ...end, code: 0 }, { ...long, cut: true }), "The command ran in a terminal and worked (exit code 0, 12 s). Its output: /data/x.txt (its newest lines only, deleted after 24 hours).");
});

test("the file is private, goes after a day, and at once with its workspace", async t => {
  const dir = join(await tempDir(t, "command-output-"), "terminal-output"); let now = Date.now();
  const out = new TerminalOutput(dir, () => now); t.after(() => out.stop());
  const a = await out.save("ws/../1", "1", { text: "one", cut: false }), b = await out.save("ws-2", "2", { text: "two", cut: false });
  assert.ok(a.path.startsWith(`${dir}/`) && !a.path.includes("..")); assert.equal(await readFile(a.path, "utf8"), "one\n");
  assert.deepEqual([(await stat(a.path)).mode & 0o777, (await stat(join(a.path, ".."))).mode & 0o777], [0o600, 0o700]);
  await out.forget("ws/../1"); assert.deepEqual(await readdir(dir), ["ws-2"]);
  await out.sweep(); assert.equal(await readFile(b.path, "utf8"), "two\n");
  await utimes(b.path, new Date(now), new Date(now)); now += OUTPUT_KEPT_MS + 1_000; await out.sweep(); assert.deepEqual(await readdir(dir), []);
});

const b64 = (s: string) => Buffer.from(s).toString("base64"), ask = { workspaceId: "ws-1", command: "make deploy", cols: 80 };
async function worker(t: { after(f: () => unknown): void }) {
  const root = await tempDir(t as never, "command-output-"), said: string[] = [], kept: boolean[] = [], out = new TerminalOutput(join(root, "terminal-output")); let made = "", reads = 0;
  const at = { lines: [P] as string[] };
  const terminals: RunTerminals = { async create(o) { made = o.args[1]!; await writeFile(join(made, "events"), "ready 1 42\n"); return { id: "t1" }; },
    ref: () => ({ write: async d => d.length, async kill() {}, async capture() { reads++; return { lines: at.lines }; } }) };
  const runs = new TerminalRuns(join(root, "terminal-runs"), { shell: () => "/bin/bash", asked: async () => true, now: () => 200_000, alive: () => true, terminals: () => terminals,
    save: (r, e, o) => out.save(r.workspaceId, String(e.endedAt), o), worked: async (_r, _e, o) => { said.push(o ? await readFile(o.path, "utf8") : "nothing"); }, failed: async (r, _e, o) => { kept.push(!!r.signIn); said.push(o ? o.text : "nothing"); } });
  t.after(() => { runs.stop(); out.stop(); });
  return { runs, said, kept, at, reads: () => reads, saved: () => readdir(join(root, "terminal-output")).catch(() => []),
    async ends(code: number, lines: string[], more = "", ran = "make deploy") { at.lines = lines; await appendFile(join(made, "events"), `start 100000 ${b64(ran)}\nend 101000 ${code}\n${more}`); await runs.read(); } };
}

test("a shared Run's output reaches the agent when it ends, whether it worked or not", async t => {
  const w = await worker(t); await w.runs.run({ ...ask, share: true });
  await w.ends(3, [`${P} make deploy`, "no table", P]); assert.deepEqual(w.said, ["no table"]);
  await w.runs.run({ ...ask, share: true }); await w.ends(0, [`${P} make deploy`, "no table", `${P} make deploy`, "deployed", P]);
  assert.deepEqual(w.said, ["no table", "deployed\n"]);
});

test("nothing is read when it isn't shared, and nothing kept of a sign-in or once something else was typed there", async t => {
  const off = await worker(t); await off.runs.run(ask); await off.ends(0, [`${P} make deploy`, "private", P]);
  assert.deepEqual([off.said, off.reads(), await off.saved()], [["nothing"], 0, []]);
  const signs = await worker(t); await signs.runs.run({ ...ask, command: "gcloud auth login", share: true }); await signs.ends(0, ["4/0Abc"], "", "gcloud auth login");
  assert.deepEqual([signs.said, signs.reads(), await signs.saved()], [["nothing"], 0, []]);
  const seen = await worker(t); await seen.runs.run({ ...ask, share: true }); await seen.runs.signedIn("t1"); await seen.ends(0, [`${P} make deploy`, "pasted", P]);
  assert.deepEqual([seen.said, await seen.saved()], [["nothing"], []], "a card saw one, though it scrolled away since");
  // Nobody had the card open: the read at the end sees it, and the card can say why the agent has no output.
  const late = await worker(t); await late.runs.run({ ...ask, share: true }); await late.ends(1, [`${P} make deploy`, "Your code: 7F3K-92QX", "failed", P]);
  assert.deepEqual([late.said, late.kept, await late.saved()], [["nothing"], [true], []]);
  const token = await worker(t); await token.runs.run({ ...ask, share: true }); await token.ends(1, [`${P} make deploy`, "DEPLOY_TOKEN=hunter2hunter2", "failed", P]);
  assert.deepEqual([token.said, token.kept], [["DEPLOY_TOKEN=<secret>\nfailed"], [false]]);
  const other = await worker(t); await other.runs.run({ ...ask, share: true }); await other.ends(1, [`${P} make deploy`, "x", `${P} cat notes`, "theirs", P], "other 101500\n");
  assert.deepEqual([other.said, await other.saved()], [["nothing"], []]);
});
