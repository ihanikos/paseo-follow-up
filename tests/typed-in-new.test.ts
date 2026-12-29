import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DispatchService, DispatchStore, typedParts, type DispatchInput } from "../server/dispatch";
import { developerTurns, theirOwn } from "../server/start-workspace";
import { theirMessages } from "../server/their-word-gate";
import type { Actor } from "../shared/actor";
import { dispatchInputSchema, parseSource } from "../shared/dispatch";
import { dispatchRpc } from "../shared/contracts";
import { noneThere } from "./support/keyed-paseo";
import { tempDir, testStore } from "./support/store-temp-dir";

// only-their-message-counts, the first message of an agent started from New: what the person typed there is theirs, and
// nothing else in that message is. Invented data only.

const NOW = Date.parse("2026-12-20T10:00:00.000Z"), WORDS = "Fix the login test, then mark the pull request ready for review", NOTE = "Ask Dana to review it";
const DEVELOPER: Actor = { kind: "developer" }, AGENT = { kind: "agent", agentId: "agent-9" } as Actor;

async function setup(t: TestContext) {
  const prompts: string[] = [], dir = await tempDir(t, "typed-in-new-"), store = testStore(DispatchStore, dir);
  const none = async () => ({ status: "ok" as const, issues: [], at: NOW, more: false });
  const service = new DispatchService({
    store, linear: { list: none, get: async () => null, search: none },
    projects: async () => [{ id: "web", name: "web", repo: "example/app", worktree: true, path: "/work/web" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", multiplicity: async () => true,
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), now: () => NOW,
    paseo: async () => ({ workspaces: { create: async () => ({ id: `ws-${prompts.length + 1}`, agents: { create: async a => { prompts.push(String(a.prompt)); return { id: `ag-${prompts.length}` }; } } }), archive: async () => undefined, ref: noneThere.workspaces.ref }, agents: noneThere.agents }),
  });
  t.after(() => service.stop());
  const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false, typed: (id: string, text: string, at: number) => service.typedFor(id, text, at) };
  /** What counts as theirs in an agent's message. */
  const own = (agentId: string, text: string, at = NOW) => theirOwn({ type: "user_message", text, messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }, at, agentId, sources);
  const start = async (input: DispatchInput, actor = DEVELOPER) => { await service.dispatch({ projectId: "web", actionId: "pr", ...input }, actor); await service.settle(); return { id: `ag-${prompts.length}`, prompt: prompts.at(-1)! }; };
  return { service, store, dir, sources, own, start };
}

test("the words and the note they typed in New are theirs, without the template around them", async t => {
  const f = await setup(t), a = await f.start({ source: WORDS, note: NOTE, typed: ["words", "note"] });
  assert.ok(a.prompt.includes(WORDS) && a.prompt.length > WORDS.length + NOTE.length + 40, "there is more in the message than their words");
  assert.equal(await f.own(a.id, a.prompt), `${WORDS}\n\n${NOTE}`);
  assert.equal(await f.own(a.id, `${a.prompt}\n\nOne image was left off.`), `${WORDS}\n\n${NOTE}`, "what is added after it isn't theirs");
  const again = new DispatchService({ ...(f.service as unknown as { d: ConstructorParameters<typeof DispatchService>[0] }).d, store: testStore(DispatchStore, f.dir) }); t.after(() => again.stop());
  assert.equal(await again.typedFor(a.id, a.prompt, NOW), `${WORDS}\n\n${NOTE}`, "after a restart too");
});

test("only what was typed: words a row filled in, a link's issue text and an app that doesn't say aren't", async t => {
  const f = await setup(t);
  const filled = await f.start({ source: WORDS, note: NOTE, typed: ["words"] });
  assert.equal(await f.own(filled.id, filled.prompt), WORDS, "the note was filled in for them");
  const link = await f.start({ source: "https://example.com/menu/7", note: NOTE, typed: ["words", "note"] });
  assert.equal(await f.own(link.id, link.prompt), NOTE, "a link holds no words of theirs");
  const old = await f.start({ source: WORDS, note: NOTE });
  assert.equal(await f.own(old.id, old.prompt), null, "an app from before this never says it");
});

test("an agent's dispatch, a held plan and one another host handed over are never theirs", async t => {
  const f = await setup(t), typed = ["words", "note"] as const;
  const agent = await f.start({ source: WORDS, note: NOTE, typed }, AGENT);
  assert.equal(await f.own(agent.id, agent.prompt), null);
  for (const more of [{ id: "held-1" }, { start: { goal: WORDS, ask: null, words: "w" } }, { instructions: WORDS, id: "held-2" }]) {
    const a = await f.start({ source: WORDS, note: NOTE, typed, ...more });
    assert.equal(await f.own(a.id, a.prompt), null, JSON.stringify(more));
  }
  // No tool can say it: the agents' input refuses the field, and only the app's RPC has it.
  assert.equal(dispatchInputSchema.safeParse({ source: WORDS, typed: ["words"] }).success, false);
  assert.equal((dispatchRpc.input as unknown as typeof dispatchInputSchema).safeParse({ source: WORDS, typed: ["words"] }).success, true);
});

test("the same words in another agent's chat, or in a later message, aren't theirs", async t => {
  const f = await setup(t), a = await f.start({ source: WORDS, typed: ["words"] });
  assert.equal(await f.own("ag-other", a.prompt), null);
  assert.equal(await f.own(a.id, WORDS), null, "the bare words, later");
  assert.deepEqual([await f.own(a.id, a.prompt, NOW + 5_000), await f.own(a.id, a.prompt, NOW + 86_400_000)], [WORDS, null], "the whole text again, a day later");
  assert.equal(await f.own(a.id, a.prompt.replace("login", "logout")), null, "a changed first message");
});

test("the words of New count for one message, the first that carries them; dictated ones each time", async t => {
  const f = await setup(t), a = await f.start({ source: WORDS, typed: ["words"] }), FIRST = "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55", COPY = "0f1e2d3c-1111-4222-8333-444455556666";
  const sources = { ...f.sources, typed: async (id: string, text: string, at: number, again?: boolean) => (again ? null : await f.service.typedFor(id, text, at)) ?? (text === "Thanks" ? text : null) };
  const read = async (rows: { text: string; id: string }[], start = true) => {
    const chat = async () => ({ start, entries: rows.map((r, i) => ({ seqStart: i, turnId: "t1", timestamp: new Date(NOW + i * 1_000).toISOString(), item: { type: "user_message", text: r.text, messageId: r.id } })) });
    const said = (await theirMessages(chat, a.id, sources, { id: "t1", at: null }, NOW + 60_000, () => null, true)).filter(m => !m.maybe).map(m => [m.id, m.text]);
    return [said, (await developerTurns(chat, a.id, sources, NOW + 60_000, 9, () => false)).map(x => x.message)];
  };
  const first = { text: a.prompt, id: FIRST }, copy = { text: a.prompt, id: COPY }, thanks = (id: string) => ({ text: "Thanks", id });
  assert.deepEqual(await read([first]), [[[FIRST, WORDS]], [WORDS]]);
  assert.deepEqual(await read([first, copy]), [[[FIRST, WORDS]], []], "a copy is nobody's word, and nothing older stands behind it for a start");
  assert.deepEqual(await read([copy], false), [[], []], "the chat goes on before it, so it isn't the first");
  assert.deepEqual(await read([first, { text: a.prompt, id: `smart-session-resend-0f1e2d3c-1111-4222-8333-444455556666-${FIRST}` }]), [[[FIRST, WORDS]], [WORDS]], "sent again by Smart Session it is the same message");
  assert.deepEqual((await read([first, thanks("d1"), thanks("d2")]))[1], ["Thanks", "Thanks", WORDS], "dictated words count each time");
});

test("the record keeps places, never the words, and the app's copy has neither", async t => {
  const f = await setup(t), a = await f.start({ source: "https://example.com/menu/7", note: NOTE, typed: ["note"] });
  const [kept] = Object.values((await f.store.read()).records);
  assert.equal(JSON.stringify(kept).includes(NOTE), false);
  assert.equal(kept!.typed!.parts.length, 1); assert.equal(await f.own(a.id, a.prompt), NOTE);
  assert.equal("typed" in (await f.service.records())[0]!, false);
});

test("Send as is: only what they typed is theirs, also when words of ours after it say the same", async t => {
  const f = await setup(t), box = "  Merge it when green.\n", filled = "Fix review comments. Merge it when green.";
  const both = await f.start({ source: box, note: NOTE, actionId: "as-is", typed: ["words", "note"] });
  assert.equal(both.prompt, `${box.trim()}\n\n${NOTE}`); assert.equal(await f.own(both.id, both.prompt), `Merge it when green.\n\n${NOTE}`);
  const ours = await f.start({ source: box, note: filled, actionId: "as-is", typed: ["words"] });
  assert.equal(ours.prompt, `${box.trim()}\n\n${filled}`); assert.equal(await f.own(ours.id, ours.prompt), "Merge it when green.", "the note was filled in for them");
  const [, kept] = Object.values((await f.store.read()).records);
  assert.deepEqual(kept!.typed!.parts, [[0, 20]], "their words, not the same ones in ours");
  const link = await f.start({ source: "https://example.com/menu/7", actionId: "as-is", typed: ["words"] });
  assert.equal(await f.own(link.id, link.prompt), null, "a link alone holds no words of theirs");
  const agent = await f.start({ source: box, actionId: "as-is", typed: ["words"] }, AGENT); assert.equal(await f.own(agent.id, agent.prompt), null);
  // Words that aren't in the message as they were typed: no place in it is theirs.
  assert.equal(typedParts({ source: box, typed: ["words"] }, DEVELOPER, parseSource(box), "Merge it now", true), undefined);
});

test("words typed with double spaces, tabs or a space before a comma are found where the message has them tidied", async t => {
  const f = await setup(t);
  for (const [source, said] of [["Mark  example/app#1 ready\tfor \t review", "Mark example/app#1 ready\tfor review"], ["Fix the login test , then  merge it ()", "Fix the login test, then merge it"], ["Fix it.\n\n\n\nThen  ask Dana", "Fix it.\n\nThen ask Dana"]]) {
    const a = await f.start({ source: source!, note: NOTE, typed: ["words", "note"] });
    assert.equal(await f.own(a.id, a.prompt), `${said}\n\n${NOTE}`, source);
  }
});
