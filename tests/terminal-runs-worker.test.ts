import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost } from "./support/hanging-host";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { until } from "./support/until";

/**
 * a-typed-command-reports-its-end (invariant 1537), on the real worker (contribute() from index.server.ts): what the
 * end of a command does to the question and the brief that asked for it. The shell's own part is terminal-runs.test.ts.
 */
type Asked = { id?: string; command?: string; ran?: { code: number; ms: number }; closed?: unknown; answer?: { words?: string } | null; state?: string };
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

test("a command that worked settles its ask; one that failed leaves it open and tells the agent once", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  await seed(host.directory, 2);
  const at = (file: string) => join(host.directory, file), done = [{ letter: "A", label: "Done", consequence: "Tells the agent it's done." }];
  const state = await json(at("state.json")), inbox = await json(at("inbox.json"));
  const command = ["make deploy", "make seed", "make docs"];
  state.workspaces[0].questions.forEach((q: Asked, i: number) => Object.assign(q, { need: "action", options: done, recommend: null, command: command[i] }));
  Object.assign(inbox.entries[FIXTURE.agentId].brief, { kind: "action", decisions: [], command: command[2], workspaceId: FIXTURE.workspaceId });
  // running-means-heard: marks an earlier worker left, on an ask that is open and on one that was closed meanwhile.
  const left = { terminal: "gone", at: new Date().toISOString() }, [openAsk, closedAsk] = ["Q8", "Q9"].map(id => ({ ...structuredClone(state.workspaces[0].questions[0]), id, title: `Check number ${id}`, question: `Run check number ${id}` }));
  state.workspaces[0].questions.push(openAsk, closedAsk);
  Object.assign(openAsk!, { need: "action", options: done, recommend: null, command: "make lint", running: left, answer: null, closed: null });
  Object.assign(closedAsk!, { need: "action", options: done, recommend: null, command: "make test", running: left, answer: null, closed: { at: left.at, reason: "you dismissed it", by: null, dismissed: true } });
  await writeFile(at("state.json"), JSON.stringify(state)); await writeFile(at("inbox.json"), JSON.stringify(inbox));
  process.env.SHELL = "/bin/bash";

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(() => stop());
  const prepare = async (command: string) => {
    const h = handlers.get("follow.terminal-run")!;
    return (await h.run(await h.input.parseAsync({ workspaceId: FIXTURE.workspaceId, command }), { paseo: {} }) as { start: { args: string[] } | null }).start;
  };
  const question = async (id: string): Promise<Asked> => (await json(at("state.json"))).workspaces[0].questions.find((q: Asked) => q.id === id);
  const brief = async (): Promise<Asked> => (await json(at("inbox.json"))).entries[FIXTURE.agentId].brief;
  const queued = async (): Promise<string[]> => existsSync(at("queue.json")) ? [...(await readFile(at("queue.json"), "utf8")).matchAll(/"id":\s*"(terminal-run:[^"]+)"/g)].map(m => m[1]!) : [];
  /** The shell's lines: it ended a minute ago, so nobody is about to run it again. */
  const ended = async (args: string[], command: string, code: number) => { const end = Date.now() - 60_000; await writeFile(join(args[1]!, "events"), `ready 1 ${process.pid}\nstart ${end - 12_000} ${Buffer.from(command).toString("base64")}\nend ${end} ${code}\n`); };

  assert.equal(await prepare("make coffee"), null, "nobody asked for it");
  const marks = async () => Promise.all(["Q8", "Q9"].map(async id => { const q = await question(id) as Asked & { running?: unknown }; return [!!q.running, q.ran?.code]; }));
  await until(async () => !(await marks()).some(([running]) => running), "nobody says Running any more", 30_000);
  assert.deepEqual(await marks(), [[false, null], [false, undefined]], "the open one says nobody knows how it ended; the closed one can come back clean");
  const [deploy, seeded, docs] = [await prepare(command[0]!), await prepare(command[1]!), await prepare(command[2]!)];
  assert.ok(deploy && seeded && docs);

  await ended(seeded.args, command[1]!, 2);
  await until(async () => (await question("Q2")).ran?.code === 2 && (await queued()).length > 0, "the failure is on its ask and on its way to the agent", 30_000);
  assert.equal((await question("Q2")).ran!.ms, 12_000);
  assert.ok(!(await question("Q2")).closed && !(await question("Q2")).answer, "still open");
  assert.ok(!(await question("Q1")).ran && !(await question("Q1")).answer, "the other ask is not touched");

  await ended(deploy.args, command[0]!, 0); await ended(docs.args, command[2]!, 0);
  await until(async () => !!(await question("Q1")).answer && (await brief()).state !== "open", "both that worked are settled", 30_000);
  assert.match(JSON.stringify((await question("Q1")).answer), /worked \(exit code 0, 12 s\)/);
  // a-done-nobody-pressed-allows-nothing: both go out under Follow-up's name, never the developer's.
  type Row = { kind: string; by?: string; text: string };
  let sent: Row[] = [];
  // The answer is saved first and its message is queued right after.
  await until(async () => { sent = ((await json(at("queue.json"))).items as Row[]).filter(i => i.kind === "answer" || i.kind === "brief"); return ["answer", "brief"].every(kind => sent.some(i => i.kind === kind)); }, "both messages are queued", 30_000);
  assert.deepEqual(sent.map(i => [i.kind, i.by]).sort(), [["answer", "agent:follow-up"], ["brief", "agent:follow-up"]]);
  for (const i of sent) assert.match(i.text, /\nAnswered by Follow-up \(agent follow-up\) for the developer\.$/);
  await until(() => !existsSync(deploy.args[1]!) && !existsSync(docs.args[1]!), "their folders are gone");
  assert.ok(existsSync(seeded.args[1]!), "the failed one can be run again in its tab");
  assert.equal(new Set(await queued()).size, 1, "one message for the failure, none for the others");
  assert.ok(!(await question("Q2")).answer, "and it still waits for the developer");
});
