/**
 * a-sign-in-comes-back-to-its-command: a sign-in that ends on localhost, pressed in a browser on another computer. Its
 * last address, pasted into the card's terminal, is asked for on the command's own computer, and nothing else ever is.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ANSWER_WITHIN_MS, answerLocally } from "../server/local-answer";
import { TerminalScreens, type Connect } from "../server/terminal-screens";
import { addressBack, endsAt, screenOf, type ScreenEvent } from "../shared/terminal-screen";
import { until } from "./support/until";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AskWatch } from "../server/terminal-asks";
import { SignInWait } from "../shared/terminal-asks";
import { TerminalRuns, type RunTerminals } from "../server/terminal-runs";
import { tempDir } from "./support/store-temp-dir";

const page = (port: number, more = "") => `https://accounts.example.com/o/auth?redirect_uri=http%3A%2F%2Flocalhost%3A${port}%2F&state=made-up${more}`;
/** The command, waiting for its sign-in. */
async function waits(t: { after(f: () => unknown): void }, answer: (server: Server) => { status: number; headers?: Record<string, string> } | null = () => ({ status: 200 })) {
  const heard: IncomingMessage[] = [], server = createServer((q, s) => { heard.push(q); const a = answer(server); if (a) { s.writeHead(a.status, a.headers); s.end("Signed in. You can close this page."); } });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); t.after(() => { server.closeAllConnections(); server.close(); });
  return { heard: () => heard.map(q => `${q.method} ${q.url}`), port: (server.address() as AddressInfo).port };
}

test("where a sign-in ends is read from the printed address, and only this computer counts", () => {
  assert.equal(endsAt(page(8085)), "localhost:8085"); assert.equal(endsAt("https://accounts.example.com/o/auth?redirect_uri=http://127.0.0.1:4100/cb"), "127.0.0.1:4100");
  for (const to of ["https://app.example.com/cb", "https://localhost:8085/", "http://localhost/", "http://localhost.example.com:8085/", "http://10.0.0.5:8085/", "urn:ietf:wg:oauth:2.0:oob", ""])
    assert.equal(endsAt(`https://accounts.example.com/o/auth?redirect_uri=${encodeURIComponent(to)}`), null, to);
  const s = screenOf(["Open this page:", page(8085), "Read more at https://docs.example.com/sign-in"].map(t => ({ runs: [{ t }], wrap: false })), null);
  assert.deepEqual([s.site, s.back], ["https://docs.example.com/sign-in", page(8085)], "a later link doesn't end the wait");
});

test("only the address that came back is taken: http, this computer, the printed port, with an answer in it", () => {
  const ok = "http://localhost:8085/?state=made-up&code=made-up-too";
  assert.equal(addressBack(`  ${ok}\n`, "localhost:8085"), ok); assert.ok(addressBack("http://127.0.0.1:8085/?error=access_denied", "localhost:8085"));
  for (const no of ["y", "", "http://localhost:8086/?code=x", "http://localhost/?code=x", "https://localhost:8085/?code=x", "http://localhost:8085/", "http://10.0.0.5:8085/?code=x", "http://localhost:8085@evil.example.com/?code=x",
    "http://me:pw@localhost:8085/?code=x", "http://localhost.evil.example.com:8085/?code=x", "file:///etc/hosts?x", `${ok} rm`, `${ok}\nrm`]) assert.equal(addressBack(no, "localhost:8085"), null, no);
  assert.equal(addressBack(ok, null), null, "no sign-in here ends on this computer");
});

test("one request, no redirect followed, and a command that is gone or silent is told apart from one that answered", async t => {
  const other = await waits(t), cmd = await waits(t, () => ({ status: 302, headers: { location: `http://127.0.0.1:${other.port}/?next` } }));
  assert.equal(await answerLocally(`http://127.0.0.1:${cmd.port}/?code=made-up`, `localhost:${cmd.port}`), true);
  assert.deepEqual([cmd.heard(), other.heard()], [["GET /?code=made-up"], []]);
  assert.equal(await answerLocally(`http://127.0.0.1:${other.port}/?code=made-up`, `localhost:${cmd.port}`), false); assert.deepEqual(other.heard(), [], "another port is never asked");
  const silent = await waits(t, () => null); assert.equal(await answerLocally(`http://127.0.0.1:${silent.port}/?code=made-up`, `localhost:${silent.port}`, 50), false);
  const gone = createServer(); await new Promise<void>(r => gone.listen(0, "127.0.0.1", r)); const { port } = gone.address() as AddressInfo; await new Promise(r => gone.close(r));
  assert.equal(await answerLocally(`http://127.0.0.1:${port}/?code=made-up`, `localhost:${port}`), false);
});

test("an address the command refuses didn't come back: the card keeps asking, and the right one still works", async t => {
  let status = 400; const cmd = await waits(t, () => ({ status })), client = { async captureTerminal() { return { lines: ["$ acme login", page(cmd.port)] }; } }, events: ScreenEvent[] = [];
  const screens = new TerminalScreens((async work => work(client as never)) as Connect, async () => null); t.after(() => screens.stop());
  screens.serve("t1", async e => { events.push(e); }); await until(() => events.length > 0, "drawn");
  const last = (code: string) => `http://127.0.0.1:${cmd.port}/?code=${code}`;
  for (status of [400, 404, 500]) assert.equal(await screens.answer("t1", last("cut-off")), null, `${status}`);
  assert.equal(events.at(-1)!.back, `localhost:${cmd.port}`, "it still asks"); assert.ok(events.at(-1)!.site, "and its button is still there");
  status = 200; assert.equal(await screens.answer("t1", last("whole")), page(cmd.port)); assert.equal(cmd.heard().length, 4);
});

test("the worker asks only for a terminal a card shows, and the card stops asking once it came back", async t => {
  const cmd = await waits(t), over = new Set<string>(); let lines = ["$ acme login", page(cmd.port)];
  const client = { async captureTerminal() { return { lines }; } }, screens = new TerminalScreens((async work => work(client as never)) as Connect, async () => null, undefined, (_id, address) => over.has(address)); t.after(() => screens.stop());
  const last = `http://127.0.0.1:${cmd.port}/?code=made-up`, events: ScreenEvent[] = [];
  assert.equal(await screens.answer("t1", last), null, "no card shows it"); assert.deepEqual(cmd.heard(), []);
  screens.serve("t1", async e => { events.push(e); }); await until(() => events.length > 0, "drawn");
  assert.equal(events.at(-1)!.back, `localhost:${cmd.port}`); assert.doesNotMatch(JSON.stringify(events.at(-1)!.back), /made-up/);
  assert.deepEqual(await Promise.all([screens.answer("t1", last), screens.answer("t1", last)]), [page(cmd.port), page(cmd.port)], "pasted twice at once: one request, one answer"); over.add(page(cmd.port)); screens.signInOver("t1"); await until(() => events.at(-1)!.back === null, "it asks for it no more");
  assert.deepEqual(cmd.heard(), ["GET /?code=made-up"]); assert.equal(events.at(-1)!.site, null, "and its button is gone");
  assert.equal(await screens.answer("t1", last), null, "it came back already"); assert.equal(cmd.heard().length, 1);
  lines = [...lines, "And now for the second one:", page(cmd.port, "&second=1")]; await until(() => events.at(-1)!.back !== null, "a second sign-in on the same port");
});

test("once its address was taken the command waits for nobody, even when it says nothing about it", async t => {
  const dir = await tempDir(t as never, "sign-in-back-"), at = { now: 100_000 }, heard: string[] = [], lines = ["$ acme login", page(8085)]; let made = "";
  const terminals: RunTerminals = { async create(o) { made = o.args[1]!; await writeFile(join(made, "events"), "ready 1 42\n"); return { id: "t1" }; }, ref: () => ({ write: async d => d.length, async kill() {}, capture: async () => ({ lines }) }) };
  const runs = new TerminalRuns(join(dir, "terminal-runs"), { shell: () => "/bin/bash", asked: async () => true, now: () => at.now, alive: () => true, terminals: () => terminals, worked: async () => undefined, failed: async () => undefined,
    watch: (_pid, command, read, signIn) => new AskWatch(1, command, read, "darwin", signIn), asks: async r => { heard.push(r.asks ? "asks" : "goes on"); }, signInOver: id => { heard.push(`over on ${id}`); } });
  t.after(() => runs.stop()); await runs.run({ workspaceId: "ws-1", command: "acme login", cols: 80 }); await appendFile(join(made, "events"), `start 100000 ${Buffer.from("acme login").toString("base64")}\n`);
  await runs.read(); await runs.read(); assert.deepEqual(heard, ["asks"]); assert.equal(runs.signInOver("t1", page(8085)), false);
  await runs.answered("t1", page(8085)); await runs.read(); await runs.read(); assert.deepEqual(heard, ["asks", "over on t1", "goes on"]); assert.equal(runs.signInOver("t1", page(8085)), true);
});

/** A card on terminal t1, drawn from `lines`, whose answered sign-ins are in `over`. */
async function card(t: { after(f: () => unknown): void }, lines: () => string[], over = new Set<string>(), within?: number) {
  const events: ScreenEvent[] = [], client = { async captureTerminal() { return { lines: lines() }; } };
  const screens = new TerminalScreens((async work => work(client as never)) as Connect, async () => null, undefined, (_id, address) => over.has(address), () => [...over], within); t.after(() => screens.stop());
  const show = async (id = "t1") => { const n = events.length, close = screens.serve(id, async e => { events.push(e); }); await until(() => events.length > n, "drawn"); return close; };
  return { screens, events, show, took: (printed: string) => { over.add(printed); screens.signInOver("t1"); } };
}
const last = (port: number, state = "made-up") => `http://127.0.0.1:${port}/?state=${state}&code=made-up-too`;

test("closing the card and opening it again never asks twice, and two terminals don't share a request", async t => {
  let go = () => {}; const held: (() => void)[] = [], heard: string[] = [], server = createServer((q, s) => { heard.push(q.url!); held.push(() => { s.writeHead(200); s.end(); }); go(); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); t.after(() => { server.closeAllConnections(); server.close(); }); const { port } = server.address() as AddressInfo;
  const { screens, show } = await card(t, () => ["$ acme login", page(port)]), close = await show(), first = screens.answer("t1", last(port)); await until(() => heard.length === 1, "asked");
  close(); await show(); const again = screens.answer("t1", last(port)); await show("t2"); const other = screens.answer("t2", last(port));
  await until(() => heard.length === 2, "the other terminal asks its own"); held.forEach(f => f()); assert.deepEqual(await Promise.all([first, again, other]), Array(3).fill(page(port))); assert.equal(heard.length, 2);
});

test("every end lets the same paste work again: refused, dropped, silent, answering bit by bit", async t => {
  let how = ""; const cmd = createServer((q, s) => {
    if (how === "refused") { s.writeHead(400); s.end(); } else if (how === "dropped") q.socket.destroy(); else if (how === "took it") { s.writeHead(200); s.end(); }
    else if (how === "bit by bit") { q.socket.write("HTTP/1.1 200 OK\r\n"); const i = setInterval(() => q.socket.write("x-wait: 1\r\n"), 20); q.socket.on("close", () => clearInterval(i)); }
  });
  await new Promise<void>(r => cmd.listen(0, "127.0.0.1", r)); t.after(() => { cmd.closeAllConnections(); cmd.close(); }); const { port } = cmd.address() as AddressInfo;
  const { screens, show } = await card(t, () => ["$ acme login", page(port)], undefined, 200); await show();
  const from = performance.now(); for (how of ["refused", "dropped", "silent", "bit by bit"]) assert.equal(await screens.answer("t1", last(port)), null, how);
  assert.ok(performance.now() - from < 10_000, "a command that never finishes its answer has the same end");
  how = "took it"; assert.equal(await screens.answer("t1", last(port)), page(port));
});

test("the wait for a silent command has an end, well under Paseo's 30 seconds (the exception in rpc-ack.test.ts)", async t => {
  const cmd = await waits(t, () => null), { screens, show } = await card(t, () => ["$ acme login", page(cmd.port)], undefined, 700); await show();
  const from = performance.now(); assert.equal(await screens.answer("t1", last(cmd.port)), null); const ms = performance.now() - from;
  assert.ok(ms > 500, `it does wait: ${ms}`); assert.equal(cmd.heard().length, 1); assert.ok(ANSWER_WITHIN_MS <= 10_000);
});

test("pasted again after it worked: nothing is asked and nothing is refused, but another sign-in still goes through", async t => {
  const cmd = await waits(t), one = page(cmd.port); let lines = ["$ acme login", one]; const { screens, events, show, took } = await card(t, () => lines); await show();
  assert.equal(await screens.answer("t1", last(cmd.port)), one); took(one); await until(() => events.at(-1)!.back === null, "it came back");
  assert.deepEqual(events.at(-1)!.came, [`localhost:${cmd.port}`], "the card learns the port only"); assert.doesNotMatch(JSON.stringify(events.at(-1)!.came), /made-up/);
  assert.equal(await screens.answer("t1", last(cmd.port)), true); assert.equal(await screens.answer("t1", last(cmd.port + 1)), null, "another port"); assert.equal(cmd.heard().length, 1);
  const two = one.replace("state=made-up", "state=another"); lines = [...lines, "And one more:", two]; await until(() => events.at(-1)!.back !== null, "a second one on the same port");
  assert.equal(await screens.answer("t1", last(cmd.port)), true, "the first one's address again"); assert.equal(cmd.heard().length, 1, "isn't given to the second");
  assert.equal(await screens.answer("t1", last(cmd.port, "another")), two); assert.equal(cmd.heard().length, 2);
});

test("a second sign-in printed while the first is answered keeps waiting, also after a worker restart", async t => {
  const dir = await tempDir(t as never, "two-sign-ins-"), heard: string[] = [], one = page(8085), two = page(8086); let lines = ["$ acme login", one], made = "";
  const terminals: RunTerminals = { async create(o) { made = o.args[1]!; await writeFile(join(made, "events"), "ready 1 42\n"); return { id: "t1" }; }, ref: () => ({ write: async d => d.length, async kill() {}, capture: async () => ({ lines }) }) };
  const worker = () => new TerminalRuns(join(dir, "terminal-runs"), { shell: () => "/bin/bash", asked: async () => true, now: () => 100_000, alive: () => true, born: async () => null, terminals: () => terminals, worked: async () => undefined, failed: async () => undefined,
    watch: (_pid, command, read, signIn) => new AskWatch(1, command, read, "darwin", signIn), asks: async r => { heard.push(r.asks ? "asks" : "goes on"); } });
  const looks = async (r: TerminalRuns) => { for (let i = 0; i < 4; i++) await r.read(); };
  const first = worker(); t.after(() => first.stop()); await first.run({ workspaceId: "ws-1", command: "acme login", cols: 80 }); await appendFile(join(made, "events"), `start 100000 ${Buffer.from("acme login").toString("base64")}\n`);
  await looks(first); assert.deepEqual(heard, ["asks"]); lines = [...lines, "And one more:", two]; await looks(first); heard.length = 0;
  await first.answered("t1", one); assert.deepEqual([first.signInOver("t1", one), first.signInOver("t1", two)], [true, false]); await looks(first); assert.doesNotMatch(heard.join(), /goes on$/);
  await first.stop(); const next = worker(); t.after(() => next.stop()); await next.restore(); heard.length = 0; await looks(next); assert.equal(next.signInOver("t1", two), false, "after a restart"); assert.doesNotMatch(heard.join(), /goes on$/);
  await next.answered("t1", two); await looks(next); assert.match(heard.join(), /goes on$/, "and its own answer ends it"); await next.stop();
  const third = worker(); t.after(() => third.stop()); await third.restore(); heard.length = 0; await looks(third); assert.doesNotMatch(heard.join(), /asks/, "both are over after one more restart");
});

test("over ends the sign-in it names and what stood before it, never a newer one", () => {
  const see = (s: SignInWait, ...lines: string[]) => s.look(["$ acme login", ...lines], { quiet: true, wrote: false, asked: false, cols: 400 }), a = page(8085), b = page(8086), c = page(8087);
  const s = new SignInWait("acme login"); see(s, a, b); s.over(a); assert.deepEqual([...s.past], [a]); assert.equal(see(s, a, b), true, "b waits on");
  s.over(b); assert.equal(see(s, a, b), false); const older = new SignInWait("acme login"); see(older, a, b); older.over(b); assert.equal(see(older, a, b), false, "the older one doesn't come back");
  const gone = new SignInWait("acme login"); see(gone, a); see(gone, c); gone.over(a); assert.equal(see(gone, c), true, "the first scrolled away");
  const docs = new SignInWait("acme login"); see(docs, a, "More at https://docs.example.com/"); docs.over(a); assert.equal(docs.open, false, "a link under it is no newer sign-in"); assert.equal(see(docs, a, "More at https://docs.example.com/"), false);
});
