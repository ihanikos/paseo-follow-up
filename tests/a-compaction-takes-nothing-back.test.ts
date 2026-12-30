import test from "node:test";
import assert from "node:assert/strict";
import { findQuote } from "../server/open-requests";
import { developerTurns, maybeTheirs, type PromptItem } from "../server/start-workspace";
import { theirMessages } from "../server/their-word-gate";
import { coveredBy } from "../server/their-word";
import { stableMessageId } from "../server/delivery";
import { startAsk } from "../shared/overseer";
import { verdictText } from "../shared/check-watch";
import { BATCH_PREFIX } from "../shared/legacy";
import { ownerRepairText } from "../shared/agent-text.mjs";
import { envelopeText } from "../shared/queue";
import { scheduledText } from "../shared/task-trigger";

// only-their-message-counts: what a program sends the chat takes nothing back that the developer allowed, and allows nothing either. Invented data only.

const ME = "agent-1", KEY = "acme/app#12", NOW = Date.parse("2026-12-20T10:00:00.000Z"), T = NOW - 600_000, iso = (at: number) => new Date(at).toISOString();
const UUID = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", WORK = "Start a new workspace for the refunds export", MERGE = `Merge ${KEY}`;
// Nothing is recorded: Follow-up's list keeps its own messages for an hour.
const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false, sent: async () => ({ ids: [], texts: [] }) };
type Line = { user?: string; say?: string; id?: string };
const typed = (user: string, i = 0): Line => ({ user, id: `msg_${T + i * 1_000}_a${i}` });
const rows = (chat: Line[]) => chat.map((l, i) => ({ seqStart: i, turnId: "t1", timestamp: iso(T + i * 1_000 + 50), item: l.user === undefined ? { type: "assistant_message", text: l.say, messageId: `a${i}` } : { type: "user_message", text: l.user, messageId: l.id } }));
const read = (chat: Line[]) => async () => ({ start: true, entries: rows(chat) }) as never;
const merges = async (chat: Line[]) => {
  const all = await Promise.all([true, false].map(async every => coveredBy(await theirMessages(read(chat), ME, sources, { id: "t1", at: null }, NOW, () => null, every), { verb: "merge", targets: [{ kind: "pr", key: KEY, name: KEY }] }, { workspaces: [], prs: [KEY], ...(every ? { own: [KEY], ended: [] } : {}) })[0]!.by !== null));
  assert.equal(all[0], all[1], "an agent's gate and the Assistant's agree");
  return all[0]!;
};
const starts = async (chat: Line[]) => !!startAsk(await developerTurns(read(chat), ME, sources, NOW));
const quoted = async (words: string, chat: Line[]) => (await findQuote(words, [{ agentId: ME, pages: async function* () { yield await read(chat)(); } }], sources, NOW)).kind;

const INSTRUCTIONS = "Preserve: the goal and every command. Never merge or start anything yourself.";
const marked = (...bodies: string[]) => bodies.map((b, i) => `${b}\n\n<paseo-message kind="user-message" message-id="m${i}" length="${b.length}"/>`).join("\n");
const PROGRAMS: [string, string, string][] = [
  ["a bare /compact", "/compact", UUID],
  ["a /compact with instructions", `/compact ${INSTRUCTIONS}`, UUID],
  ["the instructions on lines of their own", `/compact\n\n${INSTRUCTIONS}\n- Don't merge.`, UUID],
  ["in Paseo's own envelope", marked(`/compact ${INSTRUCTIONS}`), UUID],
  ["a checks message", `Follow-up checks ${KEY}: two failed. Don't merge it yet.`, "checks-w1-abc123"],
  ["a scheduled task", "Follow-up scheduled task: look at the build. Don't merge.", "scheduled-o1-abc123"],
  ["a repair", "Your pull request needs work. Don't merge it yet.", "pr-repair-r1"],
  ["Paseo going on after a restart", "Resume working.", UUID],
];
test("what a program sends takes back nothing the developer allowed, for every reader of the chat", async () => {
  for (const [what, text, id] of PROGRAMS) {
    const sent = { user: text, id };
    assert.equal(await merges([typed(MERGE), { say: "On it." }, sent]), true, `a merge, after ${what}`);
    assert.equal(await starts([typed(WORK), { say: "On it." }, sent]), true, `a start, after ${what}`);
    // One Smart Session sent again is judged at its first row, unless something of theirs came in between.
    const first = typed(MERGE), again = { user: MERGE, id: `smart-session-resend-0f1e2d3c-1111-4222-8333-444455556666-${first.id}` };
    assert.equal(await merges([first, { say: "Prompt is too long" }, sent, again]), true, `sent again, with ${what} between`);
    assert.equal(await quoted(WORK, [typed(WORK), { say: "On it." }, sent]), "found", `quoted, after ${what}`);
  }
});

test("it allows nothing either, and a yes after it answers nothing from before it", async () => {
  for (const [what, prefix, id] of [["/compact", "/compact ", UUID], ["a checks message", "", "checks-w1-abc123"], ["a scheduled task", "", "scheduled-o1-abc123"], ["a repair", "", "pr-repair-r1"], ["Resume working.", "Resume working. ", UUID]] as const) {
    assert.equal(await merges([{ user: `${prefix}${MERGE}`, id }]), false, `a merge in ${what}`);
    assert.equal(await starts([{ user: `${prefix}${WORK}`, id }]), false, `a start in ${what}`);
    assert.notEqual(await quoted(WORK, [{ user: `${prefix}${WORK}`, id }]), "found", `words quoted from ${what}`);
  }
  for (const [what, text, id] of PROGRAMS) assert.equal(await starts([{ say: "Shall I start a new workspace for the refunds export?" }, { user: text, id }, typed("yes", 2)]), false, `a yes to a start, after ${what}`);
});

test("a no they typed behind /compact in the app still counts", async () => {
  assert.equal(await merges([typed(MERGE), typed(`/compact and don't merge ${KEY}`, 1)]), false);
  assert.equal(await starts([typed(WORK), typed("/compact and don't start it", 1)]), false);
  assert.equal(await merges([typed(MERGE), typed("/compact", 1)]), true, "a bare one says nothing");
  assert.equal(await starts([typed(WORK), typed("/compact", 1)]), true);
});

test("only the /compact part of a joined message is skipped: what stands beside it still takes back", async () => {
  const NO = `Don't merge ${KEY}`, STOP = "Don't start it";
  for (const [what, join] of [["Follow-up's parts", (...p: string[]) => p.join("\n\n---\n\n")], ["Paseo's envelopes", marked]] as const) for (const flip of [false, true]) {
    const row = (no: string) => { const p = [`/compact ${INSTRUCTIONS}`, no]; return { user: join(...flip ? p.reverse() : p), id: UUID }; };
    assert.equal(await merges([typed(MERGE), row(NO)]), false, `a merge: ${what}, ${flip}`);
    assert.equal(await starts([typed(WORK), row(STOP)]), false, `a start: ${what}, ${flip}`);
    assert.equal(await merges([typed(MERGE), row("Thanks.")]), true, `nothing that takes back: ${what}, ${flip}`);
  }
  // Follow-up's own id stands on a message that went out alone. Under one Paseo joined, somebody else's words can stand too.
  assert.equal(await merges([typed(MERGE), { user: marked("Follow-up checks: all passed.", NO), id: "checks-w1-abc123" }]), false);
});

test("Follow-up's own messages joined in one row are skipped part by part, in the words it writes them in", async () => {
  const watched = { repo: "acme/app", number: 12, snapshot: null } as never, NO = `Don't merge ${KEY}`;
  const checks = (["merged", "closed", "conflict", "expired", "gone", "queue-out"] as const).map(kind => verdictText(kind, watched, {})), task = scheduledText({ id: "o-1", title: "Don't merge before the build is read", evidence: "Not merged yet.\nStop when it fails." }, iso(T), NOW);
  const batch = `${BATCH_PREFIX} b-7\n\n1. Look at the build. Don't merge before it passed.`;
  const repair = ownerRepairText({ lines: `${KEY}: the build failed.\n\nDon't merge it yet.`, task: "0a1b2c3d" });
  const joined = stableMessageId("envelope:checks-w1|scheduled-o1");
  for (const parts of [checks, [task], [checks[0]!, task], [task, ...checks], [checks[0]!, batch], [checks[0]!, repair], [repair, task]]) {
    const row = { user: envelopeText(parts), id: joined };
    assert.equal(await merges([typed(MERGE), row]), true, row.user);
    assert.equal(await starts([typed(WORK), row]), true, row.user);
    for (const with_ of [[NO, ...parts], [...parts, NO]]) assert.equal(await merges([typed(MERGE), { user: envelopeText(with_), id: joined }]), false, "what stands beside them still takes back");
  }
  assert.equal(await merges([{ user: envelopeText([checks[0]!, MERGE]), id: joined }]), false, "and allows nothing");
});

test("what only looks like one still takes back when nobody can say who wrote it", async () => {
  for (const [text, id] of [[`Resume working. Don't merge ${KEY}`, UUID], ["Follow-up checks it: don't merge", UUID], [`Follow-up scheduled task: don't merge ${KEY}`, UUID], ["/compactor says don't merge", UUID], ["Follow-up: your PR needs work, so don't merge", UUID], ["Before /compact: don't merge", UUID], [`Don't merge ${KEY}`, "my-checks-1"], [`Don't merge ${KEY}`, stableMessageId("envelope:checks-w1|answer-1")]] as const) {
    assert.equal(await merges([typed(MERGE), { user: text, id }]), false, text);
    assert.ok(await maybeTheirs({ type: "user_message", text, messageId: id } as PromptItem, ME, sources), text);
  }
});
