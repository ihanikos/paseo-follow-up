import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentsNow, stopAndCheck, type UndoClient, type UndoReads } from "../server/started-undo";
import { ASSISTANT_UNDO_MS, dispatchRecordSchema, undoable } from "../shared/dispatch";
import { createdCard } from "../shared/created";
import { recordLine } from "../shared/new-view";
import { fileTempDir } from "./support/store-temp-dir";
import { heldFixture, NOW } from "./support/held-plans";

// an-undo-loses-nothing (invariant a-true-quote-starts-it): Undo of a start the Assistant made stops its agent, and
// keeps the workspace when anything in it would be lost or can't be read. Real git, invented names.

const root = fileTempDir("undo-");
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Alice", "-c", "user.email=alice@example.com", ...args], { stdio: "pipe" });
let n = 0;
/** A checkout on its own branch, with everything pushed. */
function checkout() {
  const at = join(root, `r${++n}`), work = join(at, "work"); mkdirSync(at);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(at, "origin")]); execFileSync("git", ["init", "-q", "-b", "main", work]);
  git(work, "remote", "add", "origin", join(at, "origin")); git(work, "commit", "-q", "--allow-empty", "-m", "start"); git(work, "push", "-q", "origin", "main"); git(work, "checkout", "-q", "-b", "importer");
  return work;
}
const started = { workspaceId: "w1", agentId: "a1" };
const reads = (cwd: string, over: Partial<UndoReads> = {}, steps: string[] = []): UndoReads => ({ stop: async id => { steps.push(`stop ${id}`); }, agents: async () => [{ id: "a1" }], terminals: async () => 0, cwds: () => { steps.push("read"); return [cwd]; }, ...over });

test("a clean workspace holds nothing, and its agent stops before anything is read", async () => {
  const steps: string[] = [];
  assert.equal(await stopAndCheck(started, reads(checkout(), {}, steps)), null);
  assert.deepEqual(steps, ["stop a1", "read"]);
});

test("work that isn't committed or pushed keeps the workspace, and is named", async () => {
  const work = checkout();
  writeFileSync(join(work, "notes.md"), "x");
  assert.equal(await stopAndCheck(started, reads(work)), "Its agent is stopped. The workspace stays: it has 1 changed file.");
  git(work, "add", "."); git(work, "commit", "-q", "-m", "one"); git(work, "commit", "-q", "--allow-empty", "-m", "two");
  assert.equal(await stopAndCheck(started, reads(work)), "Its agent is stopped. The workspace stays: it has 2 commits that aren't pushed.");
  git(work, "push", "-q", "origin", "importer");
  assert.equal(await stopAndCheck(started, reads(work)), null);
  writeFileSync(join(work, "notes.md"), "y"); git(work, "stash", "-q");
  assert.match((await stopAndCheck(started, reads(work)))!, /it has 1 stash\./);
});

test("another agent or a terminal in it keeps it", async () => {
  const said = await stopAndCheck(started, reads(checkout(), { agents: async () => [{ id: "a1" }, { id: "a2" }], terminals: async () => 2 }));
  assert.equal(said, "Its agent is stopped. The workspace stays: it has 1 other agent and 2 open terminals.");
});

test("who is in it is asked of Paseo at the Undo: an agent opened a moment ago keeps it, and half an answer isn't one", async () => {
  const row = (id: string, more: object = {}) => ({ agent: { id, workspaceId: "w1", archivedAt: null, ...more } }), asked: unknown[] = [];
  const paseo = (entries: object[], hasMore = false) => ({ fetchAgents: async (o: unknown) => { asked.push(o); return { entries, pageInfo: { hasMore } }; } }) as unknown as UndoClient;
  const undo = (client: UndoClient) => stopAndCheck(started, reads(checkout(), { agents: id => agentsNow(client, id) }));
  assert.equal(await undo(paseo([row("a1"), row("a2")])), "Its agent is stopped. The workspace stays: it has 1 other agent.");
  assert.deepEqual((asked[0] as { filter: unknown }).filter, { workspaceId: "w1" });
  // An older Paseo that doesn't know the filter answers with everybody's; Follow-up's own helpers and archived ones are nobody.
  assert.equal(await undo(paseo([row("a1"), row("b1", { workspaceId: "w2" }), row("a3", { archivedAt: "2026-11-23T08:00:00.000Z" }), row("a4", { labels: { "acme.helper": "1" } })])), null);
  assert.match((await undo(paseo([row("a1")], true)))!, /agents Follow-up couldn't list/);
});

test("what can't be read, or takes too long, counts as held", async () => {
  const work = checkout(), fails = async () => { throw new Error("no answer"); };
  const cases: Partial<UndoReads>[] = [{ git: fails }, { cwds: () => [] }, { cwds: () => [join(root, "gone")] }, { agents: fails }, { terminals: fails }, { stop: fails },
    { git: async () => { throw Object.assign(new Error("Command timed out"), { killed: true }); } }];
  for (const [i, over] of cases.entries()) {
    const said = await stopAndCheck(started, reads(work, over));
    assert.match(said!, /The workspace stays/, String(i)); assert.ok(said!.length <= 200, "fits the record");
  }
  // Everything at once still fits it.
  assert.ok((await stopAndCheck(started, reads(work, { git: fails, agents: fails, terminals: fails, stop: fails })))!.length <= 200);
});

test("a folder outside git: any file in it keeps it", async () => {
  const at = fileTempDir("undo-plain-"), none: Partial<UndoReads> = { git: async () => { throw new Error("not a git repository"); } };
  assert.equal(await stopAndCheck(started, reads(at, none)), null);
  assert.equal(await stopAndCheck(started, reads(at)), null, "git's own words for it");
  writeFileSync(join(at, "list.txt"), "x");
  assert.match((await stopAndCheck(started, reads(at, none)))!, /The workspace stays/);
  // An empty folder inside a checkout, where git didn't answer: that isn't "outside git".
  const work = checkout(), sub = join(work, "drafts"); mkdirSync(sub); writeFileSync(join(work, "notes.md"), "x");
  assert.match((await stopAndCheck(started, reads(sub, { git: async () => { throw new Error("Command failed: git rev-parse"); } })))!, /work Follow-up couldn't check/);
});

const QUOTE = "start ACME-12 as soon as you can";
async function start(t: Parameters<typeof heldFixture>[0]) {
  const f = await heldFixture(t);
  f.tail.push({ type: "user_message", text: QUOTE, messageId: "msg_1766000000000_m1" });
  const p = await f.plan({ linear_key: "ACME-12", project: "acme/app", asked: QUOTE });
  const out = await f.confirm(p.planId!) as unknown as { dispatchId: string }; await f.settle();
  return { f, out, record: async () => (await f.parts.dispatch.record(out.dispatchId))! };
}

test("a start of the Assistant's can be undone for an hour; a clean one is put away", async t => {
  const { f, out, record } = await start(t), r = await record();
  assert.equal(Date.parse(r.undoUntil!) - NOW, ASSISTANT_UNDO_MS); assert.equal(ASSISTANT_UNDO_MS, 3_600_000);
  assert.deepEqual([undoable(r, NOW + 59 * 60_000), undoable(r, NOW + 61 * 60_000)], [true, false]);
  assert.match(recordLine(r, NOW + 1).line, /Undo for 60 min/);
  await f.parts.dispatch.undo(out.dispatchId);
  assert.deepEqual(f.archived, [r.workspaceId]);
  assert.match(recordLine(await record(), NOW).line, /undone, archived/);
  await assert.rejects(f.parts.dispatch.undo(out.dispatchId), /Already undone/);
});

test("one that holds work stays, and its line says so", async t => {
  const { f, out, record } = await start(t);
  f.world.holds = "Its agent is stopped. The workspace stays: it has 1 changed file.";
  await f.parts.dispatch.undo(out.dispatchId);
  assert.deepEqual(f.archived, []);
  assert.deepEqual([(await record()).state, (await record()).leftBehind], ["undone", f.world.holds]);
  assert.match(recordLine(await record(), NOW).line, /undone\. Its agent is stopped\. The workspace stays: it has 1 changed file\.$/);
  assert.ok(dispatchRecordSchema.parse(await record()));
});

test("after the hour Undo says that it is over and what is still there", async t => {
  const { f, out } = await start(t);
  const d = (f.parts.dispatch as unknown as { d: { now: () => number } }).d; d.now = () => NOW + 61 * 60_000;
  await assert.rejects(f.parts.dispatch.undo(out.dispatchId), /offered for an hour after the start\. "ACME-12.*" is still there/);
  assert.deepEqual(f.archived, []);
});

test("the chat shows a start of the Assistant's by its record, and any other dispatch stays Paseo's row", async t => {
  const { out, record } = await start(t);
  const call = (name: string, output: unknown) => createdCard({ name, status: "completed", error: null, detail: { type: "unknown", input: {}, output: JSON.stringify(output) } });
  assert.equal(call("mcp__follow-up__start_workspace", out)?.dispatchId, out.dispatchId);
  assert.equal(call("mcp__follow-up__dispatch", { dispatchId: out.dispatchId, record: await record() })?.dispatchId, out.dispatchId);
  const { undoMs: _hour, ...others } = await record();
  assert.equal(call("mcp__follow-up__dispatch", { dispatchId: out.dispatchId, record: others }), null);
  assert.equal(call("mcp__follow-up__start_workspace", { dryRun: true, planId: "p1" }), null);
});
