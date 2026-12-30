/**
 * a-sign-in-comes-back-to-its-command: a sign-in that ends on localhost, pressed in a browser on another computer. Its
 * last address, pasted into the card's terminal, is asked for on the command's own computer, and nothing else ever is.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { answerLocally } from "../server/local-answer";
import { TerminalScreens, type Connect } from "../server/terminal-screens";
import { addressBack, endsAt, screenOf, type ScreenEvent } from "../shared/terminal-screen";
import { until } from "./support/until";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AskWatch } from "../server/terminal-asks";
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
  assert.deepEqual(await Promise.all([screens.answer("t1", last), screens.answer("t1", last)]), [page(cmd.port), null], "pasted twice at once"); over.add(page(cmd.port)); screens.signInOver("t1"); await until(() => events.at(-1)!.back === null, "it asks for it no more");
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
