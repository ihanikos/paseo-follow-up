import { tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { countAsks, settledAsks, touchedAsks } from "../shared/turn-checks.mjs";
import { touchedAsksLine } from "../shared/agent-text.mjs";
import { channelInput } from "../shared/channel";
import { shipped } from "./support/shipped";
import { hookEnv } from "./support/hook-env";

// a-touched-ask-is-settled: the developer writes in chat while the Assistant's asks are open. The ones their words are
// about are named at the turn's start, never at its end (invariant 995). Invented data only.
const MOSS = { id: "Q3", title: "Which moss for the window pots?", options: ["Cushion moss", "Sheet moss"] };
const PAINT = { id: "Q7", title: "Paint the greenhouse door?", options: ["Green", "Leave it"] };

for (const [words, both, one] of [
  ["Q3: the first one", ["Q3"], ["Q3"]], ["q7 can wait", ["Q7"], []], ["about Q33 and Q70", [], []],
  ["take the cushion for those window sills", ["Q3"], ["Q3"]], ["use the moss we have", [], []],
  ["the greenhouse door stays as it is, and get cushion moss", ["Q3", "Q7"], ["Q3"]],
  ["yes", [], ["Q3"]], ["no, not now", [], ["Q3"]], ["ok, go ahead please", [], ["Q3"]], ["yesterday was fine", [], []],
  ["yes, and then look at why the import is slow", [], []], ["what needs me?", [], []], ["", [], []],
] as [string, string[], string[]][]) test(`"${words}" touches ${both.join(", ") || "none"} of two, ${one.join(", ") || "none"} of one`, () => {
  assert.deepEqual(touchedAsks(words, [MOSS, PAINT]), both); assert.deepEqual(touchedAsks(words, [MOSS]), one);
});

test("words that two open asks share say nothing about which one; a row without a number is never touched", () => {
  const twin = { id: "Q9", title: "Which moss for the window shelf?" };
  assert.deepEqual(touchedAsks("the window moss", [MOSS, twin]), []);
  assert.deepEqual(touchedAsks("the cushion moss for the pots", [MOSS, twin]), ["Q3"]);
  assert.deepEqual(touchedAsks("yes, the greenhouse token", [{ id: null, title: "Token for the greenhouse" }]), []);
  assert.deepEqual(touchedAsks("yes", [MOSS, { id: null, title: "Token for the greenhouse" }]), [], "two things are open");
});

test("settled, kept and left; without the reply what is open isn't judged; the count holds numbers only", () => {
  assert.deepEqual(settledAsks(["Q1", "Q3", "Q7"], [MOSS, PAINT], "Painted. Q3 stays open."), { settled: ["Q1"], kept: ["Q3"], left: ["Q7"], unseen: [] });
  assert.deepEqual(settledAsks(["Q3"], [MOSS], "See Q33."), { settled: [], kept: [], left: ["Q3"], unseen: [] });
  assert.deepEqual(settledAsks(["Q1", "Q3"], [MOSS], null), { settled: ["Q1"], kept: [], left: [], unseen: ["Q3"] });
  const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10);
  let file: unknown = { days: { [day(1)]: { turns: "x" } } };
  for (let n = 1; n <= 70; n++) file = countAsks(file, day(n), { turns: 1, left: n === 70 ? 2 : 0 });
  const days = (file as ReturnType<typeof countAsks>).days;
  assert.equal(Object.keys(days).length, 60); assert.equal(days[day(1)], undefined);
  assert.deepEqual(days[day(70)], { turns: 1, touching: 0, settled: 0, kept: 0, left: 2, unseen: 0 });
});

async function assistant(t: any) {
  const dir = await tempDir(t, "touched-asks-");
  await writeFile(join(dir, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(dir, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 10 * 60_000, clientEntry: "/x" }));
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const fire = (event: object) => new Promise<string>(resolve => {
    const p = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "ov", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "claude" }) });
    let out = ""; p.stdout.on("data", d => { out += d; }); p.on("close", () => resolve(out)); p.stdin.end(JSON.stringify({ session_id: "s", ...event }));
  });
  return {
    dir, open: (...asks: object[]) => writeFile(join(dir, "assistant-asks.json"), JSON.stringify({ version: 1, agentId: "ov", asks: asks.map(a => ({ at: new Date().toISOString(), ...a })) })),
    says: async (prompt: string) => { const out = await fire({ hook_event_name: "UserPromptSubmit", prompt }); return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : ""; },
    ends: async (last_assistant_message?: string) => assert.equal(await fire({ hook_event_name: "Stop", ...(last_assistant_message ? { last_assistant_message } : {}) }), "", "the turn's end never says a word"),
    count: async () => Object.values(JSON.parse(await readFile(join(dir, "assistant-asks-count.json"), "utf8")).days)[0],
  };
}

test("a touched ask is named at the start; left without a word it is named once more, then it is an ordinary open ask", async t => {
  const a = await assistant(t);
  await a.open(MOSS, PAINT);
  const plain = await a.says("what needs me?");
  assert.doesNotMatch(plain, /seems to be about|still open from/); assert.match(plain, /Q3 .*\n.*Q7/);
  await a.ends("Two things.");
  const first = await a.says("cushion moss for the window");
  assert.equal(first, `${plain}\nTheir message seems to be about Q3. Before you reply: record_answer, withdraw_question, or say in your reply that Q3 stays open.`);
  await a.ends("Good choice.");
  assert.equal(await a.says("thanks"), `${plain}\nQ3 is still open from their last message: settle it now if that message did.`);
  await a.ends("Any time.");
  assert.equal(await a.says("thanks"), plain, "once");
  await a.ends("Any time.");
  assert.deepEqual(await a.count(), { turns: 4, touching: 1, settled: 0, kept: 0, left: 1, unseen: 0 });
});

test("settled in the turn or kept in so many words: nothing is said again", async t => {
  const a = await assistant(t);
  await a.open(MOSS, PAINT);
  await a.says("Q3: cushion. Q7: later"); await a.open(PAINT); await a.ends("Cushion moss it is. Q7 stays open.");
  assert.doesNotMatch(await a.says("thanks"), /still open from|seems to be/);
  assert.deepEqual(await a.count(), { turns: 1, touching: 1, settled: 1, kept: 1, left: 0, unseen: 0 });
});

test("a message that joins the running turn counts as one turn, with what both touched", async t => {
  const a = await assistant(t);
  await a.open(MOSS, PAINT);
  await a.says("Q3: cushion"); const joined = await a.says("and Q7: green");
  assert.match(joined, /seems to be about Q7\./); assert.doesNotMatch(joined, /still open from/, "the turn isn't over");
  await a.ends("Done.");
  assert.match(await a.says("thanks"), /Q3, Q7 are still open from their last message: settle them now/);
  assert.deepEqual(await a.count(), { turns: 1, touching: 1, settled: 0, kept: 0, left: 2, unseen: 0 });
});

test("only the developer's own words touch an ask: not an agent's report, a schedule or a card's answer; by Slack they are theirs", async t => {
  const a = await assistant(t);
  await a.open(MOSS, PAINT);
  const words = "Q3: cushion moss for the window pots";
  for (const [what, prompt] of Object.entries({
    agent: `${words}\n\n<paseo-message kind="agent-message" message-id="m1" source-agent-id="a2" source-agent-title="Builder" length="${words.length}"/>`,
    schedule: `<paseo-system>\n${words}\n</paseo-system>`,
    answer: `Follow-up answer Q3 (Which moss for the window pots?): A — "Cushion moss"\nContinue with this choice.`,
  })) { assert.doesNotMatch(await a.says(prompt), /seems to be about/, what); await a.ends("Noted."); }
  await assert.rejects(readFile(join(a.dir, "assistant-asks-count.json")), "none of these is a turn of theirs");
  const slack = channelInput({ channel: "slack", items: [{ kind: "text", text: words }] } as never);
  assert.match(await a.says(typeof slack === "string" ? slack : (slack as { text: string }).text), /seems to be about Q3\./);
});

test("nothing open, or another agent's list: nothing is said, kept or counted", async t => {
  const a = await assistant(t);
  await a.open();
  assert.equal(await a.says("yes"), ""); await a.ends("Fine.");
  await writeFile(join(a.dir, "assistant-asks.json"), JSON.stringify({ version: 1, agentId: "someone-else", asks: [MOSS] }));
  assert.equal(await a.says("Q3: cushion"), ""); await a.ends("Fine.");
  await assert.rejects(readFile(join(a.dir, "assistant-asks-count.json")));
  assert.ok(touchedAsksLine(["Q3"], [])!.length < 170, "one short line");
});
