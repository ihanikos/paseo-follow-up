// Catch up's sent mark (invariant `catch-up-says-what-it-sent`, docs/needs-you.md#catch-up): what the developer sent the
// card's agent from Catch up (a note, or a More context ask) is recorded, goes straight to the agent that owns the
// card, and the card's footer, the More context panel and catch_up_deck all say it was sent.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ContextRequests, CONTEXT_FILE, noteRecipient } from "../server/context-requests";
import { sentMarkInFooter, sentOnCard, sentWords, type ContextRequest, type SentNote } from "../shared/catch-up";
import { catchUpDeckRpc, catchUpNoteRpc } from "../shared/contracts";
import { PARITY } from "../server/agent-parity";
import { rm, trackPersistence, fileTempDir } from "./support/store-temp-dir";

const T0 = Date.parse("2026-11-17T10:00:00.000Z");
const note = { workspaceId: "w-acme", agentId: "agent-lumen", cardKey: "agent:agent-lumen|item:merge", words: "The staging deploy is paused, merge after 15:00." };

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = fileTempDir("catch-up-sent-");
  let now = T0;
  const clock = () => now;
  const store = trackPersistence(directory, new ContextRequests(directory, clock));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, store, clock, tick: (ms: number) => { now += ms; } };
}

test("a note from Catch up is recorded as queued at once, pushes the feed and survives a restart", async t => {
  const { directory, store, clock } = await fixture(t);
  let pushes = 0;
  store.onChange = () => { pushes++; };
  const sent = await store.sendNote(note, "developer");
  assert.equal(sent.state, "queued");
  assert.equal(sent.agentId, "agent-lumen", "it goes to the card's own agent");
  assert.equal(sent.at, new Date(T0).toISOString());
  assert.match(sent.id, /^note-[0-9a-f]{8}$/);
  assert.equal(pushes, 1);
  await store.flush();
  const saved = JSON.parse(await readFile(join(directory, CONTEXT_FILE), "utf8"));
  assert.equal(saved.notes[0].id, sent.id);
  const again = trackPersistence(directory, new ContextRequests(directory, clock));
  assert.equal((await again.notes())[0].id, sent.id);
  // A note is not a question: Your questions never lists it.
  assert.equal((await again.list()).length, 0);
});

test("the queue's settle marks the note sent; a send that can't happen marks it failed", async t => {
  const { store, tick } = await fixture(t);
  const a = await store.sendNote(note, "developer");
  tick(4_000);
  const at = new Date(T0 + 4_000).toISOString();
  const sent = await store.noteDelivered(a.id, at);
  assert.equal(sent?.state, "sent");
  assert.equal(sent?.sentAt, at);
  // The first delivery wins.
  assert.equal((await store.noteDelivered(a.id, new Date(T0 + 9_000).toISOString()))?.sentAt, at);
  const b = await store.sendNote({ ...note, words: "Second thought: wait for the release." }, "developer");
  const failed = await store.noteFailed(b.id, "The agent was archived, so the message wasn't sent.");
  assert.equal(failed?.state, "failed");
  // A failed note never turns sent later.
  assert.equal((await store.noteDelivered(b.id, at))?.state, "failed");
});

test("notes are kept 30 days, like the asks", async t => {
  const { store, tick } = await fixture(t);
  await store.sendNote(note, "developer");
  tick(31 * 24 * 3_600_000);
  assert.deepEqual(await store.notes(), []);
});

test("a note goes straight to the agent that owns the card, never rerouted (no Assistant, no Overseer)", () => {
  const workspaceOf = (id: string) => id === "agent-lumen" ? "w-acme" : id === "agent-assistant" ? null : undefined;
  assert.deepEqual(noteRecipient("agent-lumen", workspaceOf, null), { agentId: "agent-lumen", workspaceId: "w-acme" });
  // An agent outside any workspace (the Assistant's own card) is still its own card's owner: it gets the note itself.
  assert.deepEqual(noteRecipient("agent-assistant", workspaceOf, null), { agentId: "agent-assistant", workspaceId: null });
  assert.ok("error" in noteRecipient("agent-gone", workspaceOf, null), "an agent the host doesn't know is refused, never sent elsewhere");
  assert.ok("error" in noteRecipient("agent-lumen", workspaceOf, "agent-lumen"), "an agent never notes itself");
});

const ask = (over: Partial<ContextRequest>): ContextRequest => ({ id: "ctx-0a1b2c3d", workspaceId: "w-acme", agentId: "agent-lumen", cardKey: "agent:agent-lumen|Q4", card: "Q4: Which import mode?", target: "agent",
  ask: "I don't get it", askedOf: "agent-lumen", state: "asking", answer: null, error: null, askedAt: new Date(T0).toISOString(), settledAt: null, deliveredAt: null, by: "developer", via: "more",
  parentId: null, readAt: null, done: null, task: null, origin: null, ...over });
const sentNote = (over: Partial<SentNote>): SentNote => ({ id: "note-0a1b2c3d", workspaceId: "w-acme", agentId: "agent-lumen", cardKey: "agent:agent-lumen|Q4", words: "Use the newer list.", by: "developer",
  state: "queued", at: new Date(T0).toISOString(), sentAt: null, error: null, ...over });

test("sentOnCard: the newest thing sent about the card, a note or a More context ask, matched on every surface", () => {
  const card = { workspaceId: "w-acme", cardKey: "agent:agent-lumen|Q4" };
  assert.equal(sentOnCard([], [], card), null);
  assert.deepEqual(sentOnCard([], [ask({})], card), { what: "ask", state: "queued", at: new Date(T0).toISOString() });
  const delivered = new Date(T0 + 2_000).toISOString();
  assert.deepEqual(sentOnCard([], [ask({ deliveredAt: delivered })], card), { what: "ask", state: "sent", at: delivered });
  // An answered ask was sent too.
  assert.equal(sentOnCard([], [ask({ deliveredAt: delivered, state: "answered" })], card)?.state, "sent");
  assert.equal(sentOnCard([], [ask({ state: "failed" })], card)?.state, "failed");
  // A withdrawn ask never reached anyone: nothing to mark.
  assert.equal(sentOnCard([], [ask({ state: "withdrawn" })], card), null);
  const later = new Date(T0 + 60_000).toISOString();
  assert.deepEqual(sentOnCard([sentNote({ at: later, state: "sent", sentAt: later })], [ask({ deliveredAt: delivered })], card), { what: "note", state: "sent", at: later });
  // The panel names the same question by workspace (ws:<id>|Q4): one card wherever it is looked at.
  assert.equal(sentOnCard([sentNote({ cardKey: "ws:w-acme|Q4" })], [], card)?.what, "note");
  assert.equal(sentOnCard([sentNote({ cardKey: "agent:agent-lumen|Q5" })], [], card), null);
});

test("sentWords: the footer's words reuse the queue's own (Queued, Sent, Failed)", () => {
  const at = "2026-11-17T09:41:00.000Z";
  assert.equal(sentWords({ what: "note", state: "sent", at }, Date.parse(at), "UTC"), "Sent · 09:41");
  assert.equal(sentWords({ what: "note", state: "queued", at }, Date.parse(at), "UTC"), "Queued");
  assert.equal(sentWords({ what: "ask", state: "failed", at }, Date.parse(at), "UTC"), "Failed");
});

test("agent parity: catch_up_deck carries each card's sent state; the developer's note RPC has its parity entry", () => {
  const out = catchUpDeckRpc.output.parse({ cards: [{ key: "k", kind: "item", workspaceId: "w-acme", agentId: "agent-lumen", title: "t", line: "l", questionId: null, item: null, context: null,
    sent: { what: "note", state: "sent", at: "2026-11-17T09:41:00.000Z" } }] });
  assert.deepEqual(out.cards[0].sent, { what: "note", state: "sent", at: "2026-11-17T09:41:00.000Z" });
  assert.equal(catchUpNoteRpc.name, "follow.catch-up-note");
  assert.ok(PARITY["follow.catch-up-note"], "follow.catch-up-note needs a PARITY entry");
});

test("the home feed pushes every field it carries: a note's change alone (queued → failed) reaches the client", async () => {
  const { homePart, homeSent } = await import("../shared/home-parts");
  const { homeValueSchema } = await import("../shared/contracts");
  const base: Record<string, unknown> = { priorities: [], rank: null, overseer: null, usage: null, usageLive: true, context: [], notes: [sentNote({})], version: "2.9.0" };
  const moved = (next: Record<string, unknown>) => homePart(homeSent(base), homeSent(next), next, 1);
  assert.ok(moved({ ...base, notes: [sentNote({ state: "failed", error: "Cancelled" })] }), "a note's state change must be sent");
  // Every field the event schema names counts (usage through usageKey), so a new field can't be left out.
  for (const field of Object.keys(homeValueSchema.shape)) {
    if (field === "usage") continue;
    assert.ok(moved({ ...base, [field]: { changed: field } }), `${field} is left out of the home feed`);
  }
});

test("the phone shows the mark once: while More context is open its sheet has it, so the bar above the footer doesn't", async () => {
  const mark = { what: "note", state: "sent", at: "2026-11-17T10:04:00.000Z" } as const;
  for (const state of ["sent", "failed", "queued"] as const) {
    assert.equal(sentMarkInFooter({ ...mark, state }, { phone: true, moreOpen: true }), false, `${state}: hidden under the open sheet`);
    assert.equal(sentMarkInFooter({ ...mark, state }, { phone: true, moreOpen: false }), true, `${state}: shown when the sheet is closed`);
  }
  assert.equal(sentMarkInFooter(null, { phone: true, moreOpen: false }), false);
  // The phone's dock draws its footer mark through the rule, not on its own.
  const src = await readFile(new URL("../client/catch-up.tsx", import.meta.url), "utf8");
  assert.match(src, /sentMarkInFooter\(sent, \{ phone: compact, moreOpen: more \}\)/);
});
