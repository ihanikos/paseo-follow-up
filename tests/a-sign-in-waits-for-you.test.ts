/**
 * A sign-in that printed its page and only waits for its network still needs the developer (`a-command-that-asks-says-so`):
 * somebody has to open that page. One of each kind: it ends on localhost, a code goes into the browser, a code comes back.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AskWatch } from "../server/terminal-asks";
import { TerminalScreens, type Connect } from "../server/terminal-screens";
import { SignInWait } from "../shared/terminal-asks";
import { signInsShown, type ScreenEvent } from "../shared/terminal-screen";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const LOCAL = "https://accounts.example.com/o/auth?client_id=1&redirect_uri=http%3A%2F%2Flocalhost%3A8085%2F&state=made-up", BACK = "https://accounts.example.com/o/auth?client_id=1&response_type=code";
/** One look: `q` quiet, `w` the program printed, `a` it asks in the terminal itself. */
const looks = (command: string, known = false) => { const s = new SignInWait(command, known); return { s, look: (lines: string[], how = "") => s.look(lines, { quiet: how.includes("q"), wrote: how.includes("w"), asked: how.includes("a") }) }; };

test("it ends on localhost: it waits once it is quiet, and no longer when the command prints on", () => {
  const { look } = looks("acme auth login"), page = ["$ acme auth login", "Open this page:", LOCAL];
  assert.equal(look(page.slice(0, 2), "q"), false, "no address yet"); assert.equal(look(page, "w"), false, "still printing"); assert.equal(look(page, "q"), true);
  look(page, "q"); assert.equal(look([...page, "pasted by the developer"]), true, "the developer's own typing isn't the command's"); assert.equal(look([...page, "pasted by the developer"], "w"), true, "it polls: that writes too");
  const late = looks("acme auth login"); late.look(page, "q"); late.look(page, "w"); assert.equal(late.look([...page, "Signed in."], ""), false, "its words came a moment later than its write");
  const done = [...page, "pasted by the developer", "Signed in as dana@example.com."]; assert.equal(look(done, "w"), false); assert.equal(look(done, "q"), false, "and it stays over");
  assert.equal(look([...done, "More at https://docs.example.com/"], "q"), false, "a later page is only a link");
  assert.equal(look([...done, "One more:", LOCAL.replace("8085", "8086")], "q"), true, "a second sign-in waits again");
});

test("a code goes into the browser: Press Enter doesn't end it, and a spinner or a clock isn't an answer", () => {
  const { look } = looks("gh auth login"), code = ["$ gh auth login", "! First copy your one-time code: 7F3K-92QX"], press = "Press Enter to open https://github.example.com/login/device in your browser...";
  assert.equal(look([...code, press], "wa"), false, "that it asks is said already"); const after = [...code, press, "! Failed opening a web browser", "  Please open the page yourself"];
  assert.equal(look(after, "w"), false); assert.equal(look(after, "q"), true, "it polls now"); assert.equal(look([...after, "✓ Authentication complete."], "w"), false); assert.equal(look([...after, "✓ Authentication complete.", "- Storing"], "q"), false);
  const spins = looks("acme login"), at = (s: string) => ["$ acme login", "Go to https://app.example.com/cli/1234", s];
  assert.equal(spins.look(at("⠋ Waiting for you 1s"), "w"), false); assert.equal(spins.look(at("⠙ Waiting for you 2s"), "w"), true, "it never goes quiet"); assert.equal(spins.look(at("⠹ Waiting for you 13s."), "w"), true); assert.equal(spins.look(at("Welcome, Dana"), "w"), false);
});

test("a code comes back into the terminal: the answered question ends it", () => {
  const { look } = looks("gcloud auth login --no-launch-browser"), page = ["$ gcloud auth login --no-launch-browser", "Go to the following link:", BACK, "Once finished, enter the verification code: "];
  assert.equal(look(page, "wa"), false, "that it asks is said already"); assert.equal(look([...page.slice(0, 3), `${page[3]}4/made-up`], "w"), false); assert.equal(look([...page.slice(0, 3), `${page[3]}4/made-up`], "q"), false, "it checks the code: nobody is needed");
});

test("only a sign-in counts, whole over its rows, and one that was over stays over after a restart", () => {
  const keys = (lines: string[], any = false) => signInsShown(lines, any).map(s => s.key);
  assert.deepEqual(keys(["Preview: https://preview.example.com/login", "Ready on http://localhost:4100/oauth?client_id=1"]), []); assert.deepEqual(keys(["See https://app.example.com/cli/1"], true), ["https://app.example.com/cli/1"]);
  const wrapped = LOCAL.match(/.{1,40}/g)!; assert.deepEqual(keys(["Open:", ...wrapped, "", "Waiting"]), [LOCAL]);
  assert.deepEqual(signInsShown(["Open:", LOCAL.slice(0, 90), LOCAL.slice(90), "Waiting"], false, 90).map(s => s.key), [LOCAL], "wrapped once"); assert.deepEqual(keys(["Open:", LOCAL, "Waiting"]), [LOCAL], "the longest line isn't a full row");
  const deploy = looks("make deploy"); assert.equal(deploy.look(["$ make deploy", "Docs: https://docs.example.com/deploy"], "q"), false); assert.equal(deploy.look(["$ make deploy", LOCAL], "q"), true, "in the middle of any command");
  const after = looks("make deploy", true); assert.equal(after.look(["$ make deploy", LOCAL, "Signed in.", "Deploying"], "q"), false); assert.equal(after.look(["$ make deploy", LOCAL, "Signed in.", "Deploying"], "q"), false);
  const pasted = looks("acme login"); assert.equal(pasted.look(["$ acme login", LOCAL], "q"), true); pasted.s.over(); assert.equal(pasted.look(["$ acme login", LOCAL], "q"), false, "its address was taken"); assert.ok(pasted.s.past.has(LOCAL));
});

test("real programs in a real terminal, and a Mac, where only the lines tell", { skip: process.platform !== "linux" }, async t => {
  const dir = await tempDir(t as never, "sign-in-waits-"); await writeFile(join(dir, "rc"), "PS1='dev$ '\n");
  // Each prints, waits as its kind does, and prints on when the file "go" is there.
  const goes = (then: string) => `const f=require("fs"),n=require("net").createServer().listen(0);const i=setInterval(()=>{if(f.existsSync(process.argv[2])){clearInterval(i);${then}}},100);`;
  const kinds: [string, string][] = [["localhost", `console.log("Open:\\n${LOCAL}");${goes('console.log("Signed in. Deploying")')}`],
    ["browser", `console.log("Your one-time code: 7F3K-92QX");${goes('console.log("Signed in. Deploying")')}`],
    ["back", `printf "Open:\\n%s\\nEnter the code: " "${BACK}"; read a; sleep 60`]];
  await Promise.all(kinds.map(async ([name, code]) => {
    const file = join(dir, name), go = join(dir, `${name}.go`), pid = join(dir, `${name}.pid`), command = `sh ${name}`; await writeFile(file, code);
    const pty = spawn("script", ["-qec", `bash --rcfile ${join(dir, "rc")} -i`, "/dev/null"], { cwd: dir, env: { ...process.env, TERM: "xterm" }, stdio: ["pipe", "pipe", "ignore"] }); t.after(() => { pty.kill("SIGKILL"); });
    let out = ""; pty.stdout.on("data", d => { out += d; }); pty.stdin.write(`echo $$ > ${pid}; stty cols 300\r`); let shell = 0; await until(async () => !!(shell = Number(await readFile(pid, "utf8").catch(() => "0"))), name);
    const watch = new AskWatch(shell, command, async () => out.replace(/\x1b\[[0-9;?]*[a-z]/gi, "").split(/\r*\n/)); pty.stdin.write(`${name === "back" ? "bash" : JSON.stringify(process.execPath)} ${file} ${go}\r`);
    await until(() => watch.look(), `${name} waits`); if (name === "back") pty.stdin.write("4/made-up\r"); else { await writeFile(go, ""); await until(() => /Signed in/.test(out), `${name} prints on`); }
    await until(async () => !await watch.look(), `${name} goes on`); let still = 0; await until(async () => { assert.equal(await watch.look(), false, name); return ++still >= 4; }, name);
  }));
  let lines = ["$ acme login", LOCAL]; const mac = new AskWatch(1, "acme login", async () => lines, "darwin"); assert.equal(await mac.look(), false); assert.equal(await mac.look(), true); lines = [...lines, "Signed in"]; assert.equal(await mac.look(), false);
});

test("the button to its page goes with it", async t => {
  const over = new Set<string>(), client = { async captureTerminal() { return { lines: ["$ acme login", LOCAL, ""] }; } }, events: ScreenEvent[] = [];
  const screens = new TerminalScreens((async work => work(client as never)) as Connect, async () => null, undefined, (_id, address) => over.has(address)); t.after(() => screens.stop());
  screens.serve("t1", async e => { events.push(e); }); await until(() => events.length > 0, "drawn"); assert.equal(events.at(-1)!.site, LOCAL);
  over.add(LOCAL); screens.signInOver("t1"); await until(() => events.at(-1)!.site === null, "gone"); assert.equal(events.at(-1)!.sign, true, "its rows still go when it ends");
  const later: ScreenEvent[] = []; screens.serve("t1", async e => { later.push(e); }); await until(() => later.length > 0, "a card opened later"); assert.equal(later[0]!.site, null);
});
