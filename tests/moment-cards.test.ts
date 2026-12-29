import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createMomentLedger, TOOL_PRESENTATION, type TimelineToolCall } from "../shared/chat";
import { viewAtRow } from "../shared/view-r";
import { CARD_TOOLS, followChatItem, momentCard, momentCardSchema, momentLabel, momentView, type MomentCard } from "../shared/moments";

/**
 * Follow-up's moments in an agent's chat are live cards that open them (invariant 195,
 * `follow-up-moments-are-live-cards`): a card shown, a question asked, a question the developer asked in chat.
 * Names, ids and words are fictional.
 */
let n = 0;
const call = (tool: string, input: Record<string, unknown>, result: unknown, o: { status?: TimelineToolCall["status"]; callId?: string; codex?: boolean } = {}): TimelineToolCall => ({
  type: "tool_call", callId: o.callId ?? `c${++n}`, name: o.codex ? `paseo.follow_${tool}` : `mcp__paseo__follow_${tool}`, status: o.status ?? "completed", error: null,
  // Claude's { output } and Codex's MCP envelope (tests/fixtures/paseo-tool-results.ts shapes).
  detail: { type: "unknown", input, output: o.codex ? { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result } : { output: result } },
});
const shown = (id = "retry-plot", extra: Record<string, unknown> = {}, o = {}) => call("show_card", { id, title: "Retry latency", blocks: [{ type: "text", text: "x" }], ...extra }, { workspaceId: "wks_acme", id, shown: true, blocks: 1, bytes: 10, notes: [] }, o);
const asked = (id = "Q4", o = {}) => call("ask_question", { title: "Retry ceiling", question: "Cap retries at 5 or 8?" }, { workspaceId: "wks_acme", question: { id, title: "Retry ceiling" }, outcome: "asked" }, o);
const noted = (requestId = "ctx-1a2b3c4d", o = {}) => call("note_question", { question: "Why do we cap retries at all?" }, { requestId, already: false, next: "…" }, o);

test("the three moments become cards in every result shape, and nothing else does", () => {
  assert.deepEqual([...CARD_TOOLS].sort(), ["ask_question", "note_question", "show_card"]);
  for (const t of CARD_TOOLS) assert.equal(TOOL_PRESENTATION[t], "moment", `${t} leaves Paseo's group as a moment`);
  for (const codex of [false, true]) {
    const card = momentCard(shown("retry-plot", {}, { codex }), createMomentLedger())!;
    assert.deepEqual(card, { kind: "card", workspaceId: "wks_acme", id: "retry-plot", title: "Retry latency" });
    assert.deepEqual(momentCardSchema.parse(card), card);
    assert.deepEqual(momentCard(asked("Q4", { codex }), createMomentLedger()), { kind: "question", workspaceId: "wks_acme", id: "Q4", title: "Retry ceiling" });
    assert.deepEqual(momentCard(noted("ctx-1a2b3c4d", { codex }), createMomentLedger()), { kind: "chat-question", requestId: "ctx-1a2b3c4d", question: "Why do we cap retries at all?" });
  }
  assert.equal(followChatItem(call("register_pr", { repo: "example/app", number: 7 }, { ok: true }), createMomentLedger()), undefined, "routine stays Paseo's");
  assert.equal(followChatItem(call("declare_done", { summary: "Shipped" }, { workspace: { id: "w", completion: { summary: "Shipped" } }, blockers: [] }), createMomentLedger())?.kind, "row", "Done keeps its card row");
});

test("unfinished, refused and removed calls stay Paseo's own tool calls", () => {
  const ledger = createMomentLedger();
  for (const status of ["running", "failed", "canceled"] as const) for (const c of [shown(), asked(), noted()]) assert.equal(followChatItem({ ...c, status }, ledger), undefined, `${c.name} ${status}`);
  assert.equal(momentCard(call("show_card", { id: "retry-plot", remove: true }, { workspaceId: "w", id: "retry-plot", shown: false, removed: true }), ledger), null, "remove is bookkeeping");
  const refused: TimelineToolCall = { ...asked(), detail: { type: "unknown", input: {}, output: { isError: true, content: [{ type: "text", text: "Tracking is inactive" }] } } };
  assert.equal(followChatItem(refused, ledger), undefined);
  assert.equal(momentCard(call("ask_question", { title: "x" }, { ok: true }), ledger), null, "no question id: no card");
});

test("never noisy: a re-shown card, a repeated question or note draws one card, the first call's", () => {
  const ledger = createMomentLedger();
  const first = shown("retry-plot", {}, { callId: "s1" });
  assert.ok(momentCard(first, ledger));
  assert.ok(momentCard(first, ledger), "re-projecting the same call keeps its card");
  assert.equal(momentCard(shown("retry-plot", { title: "Retry latency, day 2" }, { callId: "s2" }), ledger), null, "updating the card stays a grouped call");
  assert.ok(momentCard(shown("error-budget", {}, { callId: "s3" }), ledger), "another card is its own moment");
  assert.ok(momentCard(asked("Q4", { callId: "a1" }), ledger));
  assert.equal(momentCard(asked("Q4", { callId: "a2" }), ledger), null, "a duplicate ask returns the same question");
  assert.ok(momentCard(noted("ctx-1", { callId: "n1" }), ledger));
  assert.equal(momentCard(noted("ctx-1", { callId: "n2" }), ledger), null, "a second note in the turn sharpens the same request");
});

test("the off switches (#457): Agent cards off draws no card item, Questions you ask in chat off no question item", () => {
  assert.equal(followChatItem(shown(), createMomentLedger(), { enable_cards: false }), undefined);
  assert.equal(followChatItem(noted(), createMomentLedger(), { enable_chat_questions: false }), undefined);
  assert.ok(followChatItem(asked(), createMomentLedger(), { enable_cards: false, enable_chat_questions: false }), "ask_question has no switch");
  assert.ok(followChatItem(shown(), createMomentLedger(), { enable_cards: "garbage" }), "unknown is on (invariant 7)");
  assert.ok(followChatItem(shown(), createMomentLedger(), null), "not read yet is on");
});

test("a card shown: live title, opens the card; removed or unknown is words only", () => {
  const card = { kind: "card", workspaceId: "wks_acme", id: "retry-plot", title: "Retry latency" } as MomentCard;
  const ws = (cards: { id: string; title: string }[]) => ({ workspace: { shownCards: cards, questions: [] } });
  assert.deepEqual(momentView(card, ws([{ id: "retry-plot", title: "Retry latency, p95" }])), { title: "Retry latency, p95", meta: "Agent card · in Follow-up", word: "", tone: "muted", opens: "card", answer: null });
  assert.equal(momentView(card, ws([])).opens, null);
  assert.match(momentView(card, ws([])).meta, /removed/);
  assert.equal(momentView(card, {}).opens, null, "not read yet: no tap that might lead nowhere");
});

test("a question asked: waiting opens it to answer; answered says the choice; withdrawn says so", () => {
  const card = { kind: "question", workspaceId: "wks_acme", id: "Q4", title: "Retry ceiling" } as MomentCard;
  const q = { id: "Q4", title: "Retry ceiling", answer: null, closed: null, options: [{ letter: "A", label: "Cap at 5" }, { letter: "B", label: "Cap at 8" }] };
  const live = (x: object) => ({ workspace: { questions: [{ ...q, ...x }] as never } });
  const open = momentView(card, live({}));
  assert.equal(open.word, "Waiting for you"); assert.equal(open.meta, "Q4"); assert.equal(open.tone, "warning"); assert.equal(open.opens, "question");
  const answered = momentView(card, live({ answer: { choice: "B", words: "Eight, with jitter.", at: "2026-12-01T09:00:00Z", by: "developer" } }));
  assert.equal(answered.word, "Answered"); assert.equal(answered.meta, "Q4 · B · Cap at 8", "Answered is said once, by the word"); assert.equal(answered.answer, "Eight, with jitter."); assert.equal(answered.opens, null);
  assert.equal(momentView(card, live({ answer: { choice: "A", at: "x", by: "agent", agentTitle: "Billing lead" } })).meta, "Q4 · Billing lead answered A · Cap at 5");
  const closed = momentView(card, live({ closed: { at: "x", reason: "Superseded by Q5", by: null } }));
  assert.equal(closed.word, "Withdrawn"); assert.match(closed.meta, /Superseded by Q5/);
  assert.equal(momentView(card, live({ closed: { at: "x", reason: "r", by: "developer", dismissed: true } })).word, "Dismissed");
  assert.equal(momentView(card, {}).opens, null);
});

test("a question asked in chat: asking (opens Your questions), then its kept answer's first line, opened in place", () => {
  const card = { kind: "chat-question", requestId: "ctx-1", question: "Why do we cap retries at all?\nmore" } as MomentCard;
  const r = (x: object) => ({ request: { state: "asking", answer: null, workspaceId: "wks_acme", via: "chat", ...x } as never });
  const asking = momentView(card, r({}));
  assert.equal(asking.title, "Why do we cap retries at all?"); assert.equal(asking.word, "Asking"); assert.equal(asking.opens, "questions");
  const answered = momentView(card, r({ state: "chat", answer: "Unbounded retries amplify an outage.\nSecond line." }));
  assert.equal(answered.word, "Answered"); assert.equal(answered.answer, "Unbounded retries amplify an outage.", "the answer's first line, so where it is never needs hunting"); assert.equal(answered.opens, "answer", "a tap opens the whole answer in place");
  assert.match(momentView(card, r({ state: "chat", answer: null })).meta, /answered below in this chat/);
  assert.equal(momentView(card, r({ state: "withdrawn" })).opens, null);
  assert.equal(momentView(card, {}).opens, null);
  assert.equal(momentLabel(answered), "Why do we cap retries at all?. Answered. Your question · kept in Your questions. Unbounded retries amplify an outage.");
});

test("the new workspace view: a question card opens the reader at its ask, a card card at its card; Your questions has no place, so words only", () => {
  const card = { kind: "chat-question", requestId: "ctx-1", question: "Why cap retries?" } as MomentCard;
  const request = { state: "asking", answer: null, workspaceId: "wks_acme", via: "chat" } as never;
  assert.equal(momentView(card, { request }).opens, "questions", "setting off: today's view has Your questions");
  assert.equal(momentView(card, { request, newView: true }).opens, null, "setting on: no section to open, so no tap that leads nowhere");
  const q = { kind: "question", id: "Q4", title: "Retry ceiling", workspaceId: "wks_acme" } as MomentCard;
  const workspace = { questions: [{ id: "Q4", title: "Retry ceiling", answer: null, closed: null, options: [] }] } as never;
  assert.equal(momentView(q, { workspace, newView: true }).opens, "question");
  const rows = ["goal", "need:answer:Q7", "need:question:Q4", "card:retry-plot", "earlier"];
  assert.equal(viewAtRow({ kind: "question", id: "Q4" }, rows), "need:question:Q4");
  assert.equal(viewAtRow({ kind: "question", id: "Q7" }, rows), "need:answer:Q7", "an answer still to send is the question's row");
  assert.equal(viewAtRow({ kind: "question", id: "Q9" }, rows), null);
  assert.equal(viewAtRow({ kind: "card", id: "retry-plot" }, rows), "card:retry-plot");
  assert.equal(viewAtRow({ kind: "card", id: "old-plot" }, rows), null, "an Earlier card has no row: the reader opens it alone");
});

test("the new workspace view has no Your questions: a chat question's card never names it there", () => {
  const card = { kind: "chat-question", requestId: "ctx-1", question: "Why cap retries?" } as MomentCard;
  const r = (x: object, newView: boolean) => momentView(card, { request: { state: "asking", answer: null, workspaceId: "wks_acme", via: "chat", ...x } as never, newView });
  const states = [{}, { state: "chat", answer: "Unbounded retries amplify an outage." }, { state: "chat", answer: null }, { state: "withdrawn" }, { state: "failed" }];
  for (const x of states) assert.doesNotMatch(r(x, true).meta, /Your questions/, `setting on, ${JSON.stringify(x)}`);
  assert.equal(r({}, true).meta, "Your question");
  assert.equal(r(states[1]!, true).meta, "Your question");
  assert.equal(r(states[2]!, true).meta, "Your question · answered below in this chat");
  assert.equal(r({ state: "withdrawn" }, true).meta, "Your question · withdrawn");
  assert.equal(r({}, false).meta, "Your question · its answer will be kept in Your questions", "setting off: unchanged");
  assert.equal(r(states[1]!, false).meta, "Your question · kept in Your questions");
});

test("the client wires it: one transform, the live stores, the off switches at render, no RPC of its own", async () => {
  const chat = await readFile(new URL("../client/chat.tsx", import.meta.url), "utf8");
  assert.match(chat, /followChatItem\(item, moments, displayValues\(\)\)/, "the transform reads the Display switches");
  const view = await readFile(new URL("../client/moments.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /useRpc|client\.rpc|useQuery/, "live facts come from the stores the client keeps");
  assert.match(view, /useCardsOn\(\)/); assert.match(view, /enable_chat_questions/);
  for (const kind of ["card", "question", "questions"]) assert.match(view, new RegExp(`\\{ kind: "${kind}"`));
  assert.equal((view.match(/deps\.open\(/g) ?? []).length, 1, "Follow-up opens through one target");
  assert.match(view, /const newView = useNewView\(\);[\s\S]*if \(\(card\.kind/, "the card reads the view setting live, before any early return");
  const index = await readFile(new URL("../index.client.tsx", import.meta.url), "utf8");
  assert.match(index, /newViewOn\(displayValues\(\)\)[\s\S]{0,400}openViewAt\(/, "setting on: the reader at the thing");
  assert.match(index, /revealQuestion\(/); assert.match(index, /goToCard\(/);
  const reader = await readFile(new URL("../client/view-r.tsx", import.meta.url), "utf8");
  assert.match(reader, /useViewAt\(w\.id\)/, "the reader takes the chat card's target");
  assert.match(reader, /viewAtRow\(/);
  const created = await readFile(new URL("../client/created.tsx", import.meta.url), "utf8");
  assert.match(created, /TimelineCard/, "the created card and the moment cards share one frame");
});

test("one item per moment: a drawn card's follow-on calls fold into it, so no bare row repeats what the card says", () => {
  const ledger = createMomentLedger();
  const folds = (c: TimelineToolCall) => followChatItem(c, ledger)?.kind === "fold";
  assert.equal(followChatItem(shown("retry-plot", {}, { callId: "s1" }), ledger)?.kind, "moment");
  assert.ok(folds(shown("retry-plot", { title: "Retry latency, day 2" }, { callId: "s2" })), "a re-show: the card's live title says it");
  assert.ok(folds(call("show_card", { id: "retry-plot", remove: true }, { workspaceId: "wks_acme", id: "retry-plot", shown: false, removed: true }, { callId: "s3" })), "a remove: the card says removed");
  assert.equal(followChatItem(call("show_card", { id: "never-drawn", remove: true }, { workspaceId: "wks_acme", id: "never-drawn", shown: false, removed: true }), ledger), undefined, "removing a card this chat never drew stays Paseo's grouped call");
  assert.equal(followChatItem(shown("retry-plot", {}, { callId: "s4", status: "failed" } as never), ledger), undefined, "a failed follow-on stays visible");

  assert.equal(followChatItem(noted("ctx-9", { callId: "n1" }), ledger)?.kind, "moment");
  assert.ok(folds(noted("ctx-9", { callId: "n2" })), "a second note sharpens the same question");
  assert.ok(folds(call("context_reply", { requestId: "ctx-9", text: "Because…" }, { ok: true })), "the reply: the note card says Answered");
  assert.equal(followChatItem(call("context_reply", { requestId: "ctx-other", text: "…" }, { ok: true }), ledger), undefined, "a reply to a question asked elsewhere stays grouped");
  assert.equal(followChatItem(call("context_reply", { requestId: "ctx-9", text: "…" }, { ok: false }), ledger), undefined, "a refused reply stays visible");

  assert.equal(followChatItem(asked("Q4", { callId: "a1" }), ledger)?.kind, "moment");
  assert.ok(folds(asked("Q4", { callId: "a2" })), "asking again returns the same question");
  const settle = (tool: string, input: Record<string, unknown>, ws = "wks_acme") => call(tool, input, { workspaceId: ws, question: { id: "Q4", title: "Retry ceiling" } });
  assert.ok(folds(settle("record_answer", { id: "Q4", choice: "B" })), "an answer recorded from chat: the card says Answered");
  assert.ok(folds(settle("withdraw_question", { id: "Q4", reason: "Moot" })), "a withdrawal: the card says Withdrawn");
  assert.equal(followChatItem(settle("withdraw_question", { id: "Q4", reason: "Moot" }, "wks_other"), ledger), undefined, "another workspace's Q4 is another question");

  const off = createMomentLedger();
  followChatItem(shown("retry-plot", {}, { callId: "o1" }), off, { enable_cards: false });
  assert.equal(followChatItem(shown("retry-plot", {}, { callId: "o2" }), off, { enable_cards: false }), undefined, "cards off: no card drawn, so nothing folds");
});

test("the transform drops a folded call: an empty item list takes it out of Paseo's stream and its group's count", async () => {
  const chat = await readFile(new URL("../client/chat.tsx", import.meta.url), "utf8");
  assert.match(chat, /own\?\.kind === "fold"\) return \{ items: \[\] \}/);
});
