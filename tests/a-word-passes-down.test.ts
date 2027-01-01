import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { agentsAbove, StepGate } from "../server/pr-steps-gate";
import { Store } from "../server/store";
import { TheirWord } from "../server/their-word-gate";
import type { Verb } from "../server/their-word";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-pr-step-needs-permission: what the developer allowed an agent, the agents it started may do too, by Paseo's parent link and nothing else (docs/prs.md#agents-ask-first). Invented data only.

const KEY = "example/app#1", DAY = 86_400_000, SEC = 1e3;
type Line = { user?: string; assistant?: string; compaction?: true; tool?: true; /** Absent: the row has no time. */ at?: number; id?: string };
async function world(t: TestContext) {
  const dir = await tempDir(t, "word-down-"), store = testStore(Store, dir);
  await store.mutate(s => { s.workspaces = [workspace({ prs: [pr({ snapshot: snapshot({ state: "OPEN" }) })] })]; });
  const chats: Record<string, Line[]> = {}, parents: Record<string, string> = { child: "lead", grandchild: "child" }, limits: number[] = [], reads: string[] = [], closed = new Set<string>(), elsewhere: Record<string, string[]> = {};
  let n = 0;
  const make = () => {
    const word = new TheirWord({
      directory: dir, applies: async () => false, turn: () => ({ id: "t1", at: null }), sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false } as never,
      read: async (id, limit) => { limits.push(limit); reads.push(id); const all = chats[id] ?? []; return { entries: all.map((l, i) => ({ seqStart: i, ...(l.at === undefined ? {} : { timestamp: new Date(l.at).toISOString() }), turnId: "t1", item: l.user !== undefined ? { type: "user_message", text: l.user, ...(l.id === "" ? {} : { messageId: l.id }) } : l.compaction ? { type: "compaction" } : l.tool ? { type: "tool_call", name: "shell" } : { type: "assistant_message", text: l.assistant } })).slice(-limit), start: all.length <= limit } as never; },
      known: async () => ({ workspaces: [], prs: [KEY, ...Object.values(elsewhere).flat()] }), holder: async () => { throw new Error("unused"); }, store, mode: async () => "work-around", over: async () => new Map(), now: () => clock,
    });
    const holder = async (id: string) => { const w = (await store.snapshot()).workspaces[0]!; return elsewhere[id] ? { ...w, prs: elsewhere[id].map(key => pr({ key, snapshot: snapshot({ state: "OPEN" }) })) } : w; };
    return new StepGate({ answers: { prepare: async () => { throw new Error("No answers here"); }, use: async () => false, sent: async () => undefined, done: async () => undefined, newest: async () => null } as never, assistant: async () => false, holder, store, mode: async () => "work-around", asked: () => undefined, now: () => clock, mine: async () => true, workflow: async () => null, saidNo: (...a) => word.saidNo(...a), word: (c, act, work, as) => word.run(c, act, work, as), freeze: async () => { throw new Error("No card here"); },
      family: async id => {
        const above = await agentsAbove(id, a => ({ id: a, parentAgentId: parents[a] ?? null }), { loaded: a => !closed.has(a), assistant: async () => false });
        return Promise.all(above.map(async a => ({ agent: a.id, holder: await holder(a.id) })));
      } });
  };
  let gate = make();
  return {
    parents, limits, reads, closed, elsewhere, chats, restart: () => { gate = make(); },
    say: (agent: string, user: string, at = clock - 60_000, id = `msg_${at}_line${n++}`) => { (chats[agent] ??= []).push({ user, at, id }); },
    may: async (agent: string, verb: Verb = "ready", key = KEY) => await gate.run(agent, { verb, targets: [{ kind: "pr", key, name: key }] }, { tool: "pr_batch", args: { action: "ready", keys: [key] } }, async () => "ran") === "ran",
  };
}

test("a word to an agent is one to the agents it started, once for all of them", async t => {
  const f = await world(t);
  f.say("lead", "Mark #1 ready");
  assert.equal(await f.may("stranger"), false, "an agent nobody started asks");
  assert.equal(await f.may("grandchild"), true);
  f.restart();
  assert.deepEqual([await f.may("child"), await f.may("lead")], [false, false], "used by one of them is used, also after a restart");
});

test("a later no takes it back, whichever of them it was said to", async t => {
  const f = await world(t);
  f.say("lead", "Mark #1 ready", clock - 3 * SEC);
  f.say("child", "Don't mark #1 ready", clock - 2 * SEC);
  assert.equal(await f.may("child"), false);
  const g = await world(t);
  g.say("child", "Mark #1 ready", clock - 3 * SEC);
  g.say("lead", "Stop", clock - 2 * SEC);
  assert.equal(await g.may("child"), false);
  g.say("lead", "Mark #1 ready", clock - SEC);
  assert.equal(await g.may("child"), true, "and yes again");
});

test("what the parent itself wrote, an old word and one without an id pass nothing on", async t => {
  const f = await world(t);
  f.chats.lead = [{ assistant: "The developer said: mark #1 ready", at: clock - SEC }];
  f.say("lead", "Mark #1 ready", clock - 7 * DAY - SEC);
  f.say("lead", "Mark #1 ready", clock - 1, "");
  assert.equal(await f.may("child"), false);
});

test("a no to an agent above takes back also without a time, without an id or after a long time", async t => {
  for (const no of [{ id: "line-no" }, { id: "msg_no" }, { id: "", at: clock - 2 * SEC }]) {
    const f = await world(t);
    f.say("lead", "Mark #1 ready", clock - 4 * SEC); f.say("child", "Mark #1 ready", clock - 3 * SEC);
    f.chats.lead!.push({ user: "Don't mark #1 ready", ...no });
    assert.equal(await f.may("child"), false, JSON.stringify(no));
    f.say("lead", "Mark #1 ready", clock - SEC);
    assert.equal(await f.may("child"), true, "and yes again, after it in the same chat");
  }
  const g = await world(t);
  g.say("child", "Mark #1 ready", clock - 9 * DAY); g.say("lead", "Don't mark #1 ready", clock - 8 * DAY);
  assert.equal(await g.may("child"), false, "a word to itself counts longer than one to an agent above, and so does the no");
  const h = await world(t);
  h.chats.lead = [{ user: "Mark #1 ready", id: "line-yes" }];
  assert.equal(await h.may("child"), false, "a yes without a time allows nothing");
});

test("a compaction and a long chat lose nothing, and only a chat that doesn't allow it is read further back", async t => {
  const f = await world(t), work = (n: number): Line[] => Array.from({ length: n }, (_, i) => ({ tool: true, at: clock - 50_000 + i }));
  f.say("lead", "Mark #1 ready"); f.chats.lead!.push({ compaction: true, at: clock - 55_000 }, ...work(300));
  assert.equal(await f.may("lead"), true);
  assert.deepEqual(f.limits, [400]);
  f.say("lead", "Merge #1"); f.chats.lead!.push(...work(900));
  assert.equal(await f.may("lead", "merge"), true);
  assert.deepEqual(f.limits, [400, 400, 1200]);
});

test("the chat of an agent above that isn't loaded is never read, and allows nothing", async t => {
  const f = await world(t);
  f.say("lead", "Mark #1 ready");
  f.closed.add("lead");
  assert.equal(await f.may("child"), false);
  assert.deepEqual(f.reads, ["child"], "Paseo may start a closed agent again to read it");
  f.closed.clear(); f.closed.add("child"); f.reads.length = 0;
  assert.equal(await f.may("grandchild"), false, "there may be a later no in between");
  assert.deepEqual(f.reads, ["grandchild"]);
  f.closed.clear();
  assert.equal(await f.may("child"), true);
});

test("\"it\" is the pull request of the agent it was said to", async t => {
  const f = await world(t), other = "example/app#2";
  f.elsewhere.lead = [other];
  f.say("child", "Merge it");
  assert.equal(await f.may("child", "merge", other), false, "the parent's isn't meant");
  assert.equal(await f.may("child", "merge"), true, "its own, however many the parent has");
  const g = await world(t);
  g.elsewhere.lead = [other];
  g.say("lead", "Merge it");
  assert.equal(await g.may("child", "merge"), false, "the parent's was meant");
  assert.equal(await g.may("child", "merge", other), true);
  const h = await world(t);
  h.elsewhere.lead = [];
  h.say("lead", "Merge it");
  assert.equal(await h.may("child", "merge"), true, "the parent has none, so it is the child's");
});

test("a permission counts when it is newer than every row that wasn't read, in each chat that was cut", async t => {
  const work = (n: number, from: number): Line[] => Array.from({ length: n }, (_, i) => ({ tool: true, at: from + i }));
  const f = await world(t);
  f.say("lead", "Mark #1 ready", clock - 90 * SEC);
  f.say("child", "Don't mark #1 ready", clock - 80 * SEC); f.chats.child!.push(...work(900, clock - 70 * SEC));
  assert.equal(await f.may("child"), false, "the later no is found further back");
  const g = await world(t);
  g.say("lead", "Mark #1 ready", clock - 90 * SEC);
  g.say("child", "Don't mark #1 ready", clock - 80 * SEC); g.chats.child!.push(...work(1_500, clock - 70 * SEC));
  assert.equal(await g.may("child"), false, "and one that can't be read may be there");
  const h = await world(t);
  h.chats.child = work(1_500, clock - 70 * SEC);
  h.say("lead", "Mark #1 ready", clock - 2 * SEC);
  assert.equal(await h.may("child"), true, "a word newer than all that wasn't read");
  assert.ok(!h.limits.includes(1_200), "and no longer read for it");
  const own = await world(t);
  own.chats.lead = work(1_500, clock - 70 * SEC); own.chats.lead.push({ user: "Mark #1 ready", at: clock - SEC, id: "msg_1766000000000_own" });
  assert.equal(await own.may("lead"), true, "in one chat, nothing later is missing");
});

test("which one \"it\" is, is kept for each chat", async t => {
  const f = await world(t), other = "example/app#2";
  f.elsewhere.lead = [other];
  f.say("lead", "Close #2", clock - 3 * SEC);
  f.say("child", "Merge it", clock - 2 * SEC);
  assert.equal(await f.may("child", "merge", other), false, "the parent's was named in another chat");
  assert.equal(await f.may("child", "merge"), true);
});

test("a word given before an agent was started is one to it: the prompt it was started with takes nothing back", async t => {
  const ID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", BRIEF = "Read the plan and build the first part. Don't touch the tests. Send me the hash when it is done.";
  // `brief`: how the child was started, 40 seconds ago; the lead got its word 20 seconds before that.
  const make = async (brief: Partial<Line> = {}, before: Line[] = []) => {
    const f = await world(t);
    f.say("lead", "Mark #1 ready", clock - 60 * SEC);
    f.chats.child = [...before, { user: BRIEF, id: ID, at: clock - 40 * SEC, ...brief }, { assistant: "On it.", at: clock - 39 * SEC }];
    return f;
  };
  assert.equal(await (await make()).may("child"), true);
  assert.equal(await (await make({ user: "/compact Keep the plan." }, [])).may("child"), true);
  const deep = await make(); deep.chats.grandchild = [{ user: BRIEF, id: ID.replace("8", "9"), at: clock - 30 * SEC }];
  assert.equal(await deep.may("grandchild"), true, "each agent on the way down was started like that");
  const back = await make(); back.say("lead", "Don't mark #1 ready", clock - 20 * SEC);
  assert.equal(await back.may("child"), false, "taken back later: the child has nothing");
  const stop = await make(); stop.say("child", "Stop", clock - 20 * SEC);
  assert.equal(await stop.may("child"), false, "to the child too");
  assert.equal(await (await make({ user: "Don't do that yet", id: `msg_${clock - 40 * SEC}_new` })).may("child"), false, "typed by them, it is their word");
  // The first message of its chat counts against when they said it: spoken, it is their word too (heard-words-allow-nothing).
  const heard = (words: string) => `[Ear, a plugin, wrote this message at ${new Date(clock - 41 * SEC).toISOString()}. The person spoke to a speaker.]\n\nThe person said: \u201c${words}\u201d`;
  assert.equal(await (await make({ user: heard("Don't do that yet") })).may("child"), false, "spoken by them");
  assert.equal(await (await make({ user: "Don't do that yet" })).may("child"), true, "written by an agent or a program");
  for (const words of ["Good morning", "Thanks", "ok"]) {
    const typed = await (await make({ user: words, id: `msg_${clock - 40 * SEC}_new` })).may("child");
    assert.equal(await (await make({ user: heard(words) })).may("child"), typed, `spoken as typed: ${words}`);
  }
  // Only the very first one, and only when the chat was read from its start.
  const second = await make(); second.chats.child!.push({ user: BRIEF, id: ID.replace("8", "7"), at: clock - 20 * SEC });
  assert.equal(await second.may("child"), false, "a second one nobody can place");
  assert.equal(await (await make({}, [{ assistant: "Hello.", at: clock - 50 * SEC }])).may("child"), false, "something stands before it");
  const long = await make(); long.chats.child!.push(...Array.from({ length: 1_500 }, (_, i) => ({ tool: true as const, at: clock - 30 * SEC + i })));
  assert.equal(await long.may("child"), false, "its start wasn't read");
  // Several messages Paseo joined in the first row: one of them can be theirs.
  const row = (...bodies: string[]) => bodies.map((b, i) => `${b}\n\n<paseo-message kind="user-message" message-id="m${i}" length="${b.length}"/>`).join("\n");
  assert.equal(await (await make({ user: row(BRIEF) })).may("child"), true, "one marked message is still the start");
  assert.equal(await (await make({ user: row(BRIEF, "Don't mark #1 ready") })).may("child"), false, "a no joined to it counts");
  // It allows nothing, and in a chat nobody started from another agent everything is as before.
  const asks = await world(t); asks.chats.child = [{ user: "Mark #1 ready", id: ID, at: clock - 40 * SEC }];
  assert.equal(await asks.may("child"), false);
  const alone = await world(t); alone.chats.lead = [{ user: BRIEF, id: ID, at: clock - 60 * SEC }]; alone.say("lead", "Mark #1 ready", clock - 40 * SEC);
  assert.deepEqual([await alone.may("lead"), await alone.may("stranger")], [true, false]);
});
