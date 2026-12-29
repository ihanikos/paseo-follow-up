// reads-that-start-together-are-one-call. 2026-12-29: opening the app sent six small reads, each a call of its own, and
// Paseo opens a connection for every plugin call; behind a busy worker each took over a second. Fixtures are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { settle } from "./client-stores";
import { joinedRead, setAppStarted } from "../client/joined-reads";
import { agentTitlesRpc, onboardingRpc, prInboxBadgeRpc, usageRpc } from "../shared/contracts";
import { JOINED_READS, answerReads } from "../server/joined-reads";
import { NO_USAGE } from "../shared/usage";

type Call = { name: string; input: unknown };
const TITLES = { agents: [["a1", "Water the beds", "w1"]], ready: true };
const answers: Record<string, unknown> = { "follow.agent-titles": TITLES, "follow.usage": NO_USAGE };
function host(reads: (input: { reads: Call[] }) => unknown = ({ reads }) => ({ answers: reads.map(r => ({ output: answers[r.name] })) })) {
  const calls: Call[] = [];
  const rpc = async (contract: { name: string }, input: unknown) => { calls.push({ name: contract.name, input }); return contract.name === "follow.reads" ? reads(input as never) : answers[contract.name]; };
  return { client: { rpc } as never, names: () => calls.map(c => c.name) };
}

test("reads of the same moment go as one call and each gets its own answer", async () => {
  const h = host();
  const [titles, usage] = await Promise.all([joinedRead("now", h.client, agentTitlesRpc), joinedRead("now", h.client, usageRpc)]);
  assert.deepEqual(h.names(), ["follow.reads"]);
  assert.deepEqual(titles, agentTitlesRpc.output.parse(TITLES)); assert.deepEqual(usage, usageRpc.output.parse(NO_USAGE));
});

test("one read alone is its own call, as before", async () => {
  const h = host(); await joinedRead("now", h.client, usageRpc); await joinedRead("now", h.client, agentTitlesRpc);
  assert.deepEqual(h.names(), ["follow.usage", "follow.agent-titles"]);
});

test("a host that doesn't know the joined call, or an answer it lacks, is asked read by read", async () => {
  const old = host(() => { throw new Error("Unknown RPC method: follow.reads"); });
  assert.deepEqual((await Promise.all([joinedRead("now", old.client, agentTitlesRpc), joinedRead("now", old.client, usageRpc)]))[0], agentTitlesRpc.output.parse(TITLES));
  assert.deepEqual(old.names(), ["follow.reads", "follow.agent-titles", "follow.usage"]);
  const part = host(() => ({ answers: [{}, { output: NO_USAGE }] }));
  await Promise.all([joinedRead("now", part.client, agentTitlesRpc), joinedRead("now", part.client, usageRpc)]);
  assert.deepEqual(part.names(), ["follow.reads", "follow.agent-titles"], "only the one that failed");
});

test("what the first screen doesn't show waits until it is drawn, in one call", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); setAppStarted(false); const h = host(() => ({ answers: [] })); let done = 0;
  const ended = () => { done++; };
  void joinedRead("painted", h.client, onboardingRpc).then(ended, ended); void joinedRead("painted", h.client, prInboxBadgeRpc).then(ended, ended);
  await settle(); assert.deepEqual(h.names(), [], "nothing before the first paint");
  t.mock.timers.tick(1); t.mock.timers.tick(199); await settle(); assert.deepEqual(h.names(), [], "nor while the others may still join");
  t.mock.timers.tick(1); await settle(); assert.equal(done, 2, "both answered");
  assert.equal(h.names().filter(n => n === "follow.reads").length, 1);
  const later = host(); await Promise.all([joinedRead("painted", later.client, usageRpc), settle().then(() => assert.deepEqual(later.names(), ["follow.usage"], "after the start nothing waits"))]);
});

test("only plain reads may be joined, and one that fails leaves the others their answers", async () => {
  const ran: string[] = [];
  const read = async (name: string) => { ran.push(name); if (name === "follow.usage") throw new Error("busy"); return name; };
  const { answers: got } = await answerReads(["follow.send", ...JOINED_READS].map(name => ({ name, input: {} })), read);
  assert.deepEqual(ran, [...JOINED_READS], "never one that isn't on the list");
  assert.deepEqual(got, [{}, ...JOINED_READS.map(name => name === "follow.usage" ? {} : { output: name })]);
});
