import test from "node:test";
import assert from "node:assert/strict";
import { coverNote, developerAnswer, needsYouQuestions, syncTaskQuestions } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { needsYou } from "../shared/attention";
import { listForm, type ListWorkspace } from "../shared/list";
import { readFileSync } from "node:fs";
import { alertCard, joinedAsks } from "../shared/one-ask";
import { validateNeedsYou } from "../shared/brief";
import { DISMISS_REASON, isOpen } from "../shared/questions";
import { alertFailed, alertNeedKey, type Alert } from "../shared/alerts";
import type { Workspace } from "../shared/model";
import { violations } from "../shared/status-invariants";
import { clock, workspace } from "./fixtures";

/**
 * Invariant one-request-one-item. 2026-12-20, the developer: "the agent requested me the same stuff multiple times".
 * An agent connected an outside service for its workspace in three steps (trust, trust again after a scope change,
 * sign in). Each step's blocked task made a Done card; at the sign-in step the connecting plugin's own Needs-you row
 * ("Sign in to …") sat beside that card, so one request was two items and two counts. The agent also filed each step
 * up to three ways (a joined ask refused, questions=[…] refused for an action, then a restated ask). Every name below
 * is invented.
 */
const MAIN = "agent-main";
const OTHER = "agent-other";
const TASK = "Connect Skyhost and set up acme.example (DNS, security settings)";
const SIGN_IN = "Sign in to Skyhost from the card in this chat (link expires in 10 min)";
const empty = () => workspace({ prs: [], obligations: [], mainAgentId: MAIN });
const block = (w: Workspace, ask: string, id?: string) => {
  const o = updateObligation(w, { ...(id ? { id } : { title: TASK }), status: "blocked", need: "action", evidence: "Saved the MCP for this workspace.", ask, caller: MAIN });
  syncTaskQuestions(w, clock);
  return o;
};
const iso = (ms: number) => new Date(ms).toISOString();
const alert = (over: Partial<Alert> = {}): Alert => ({
  source: "example-proxy", key: "sign-in:skyhost", workspaceId: null, agentId: MAIN, title: "Sign in to Skyhost", detail: "Agents get its tools once you sign in.",
  severity: "warning", action: { label: "Sign in", plugin: "example-proxy", rpc: "sign-in-link", input: { id: "row-1" }, opens: "link" },
  since: iso(clock), expiresAt: iso(clock + 15 * 60_000), failed: null, ...over,
});
const cards = (w: Workspace) => w.questions.filter(q => q.via === "task");
const holds = (w: Workspace) => assert.deepEqual(violations(w, clock).filter(v => v.id === "one-request-one-item" || v.id === "another-plugin-s-ask-is-one-needs-you-row"), []);

test("one-request-one-item: a plugin's row about the same agent's blocked ask is that card, one item with the plugin's button", () => {
  const w = empty();
  block(w, SIGN_IN);
  w.alerts = [alert()];
  const items = needsYou(w, clock);
  assert.equal(items.length, 1, `one request, one item: ${items.map(i => i.key).join(", ")}`);
  const [card] = items;
  assert.equal(card.kind, "question");
  assert.ok(card.kind === "question" && card.alerts?.length === 1, "the card carries the plugin's button");
  assert.equal(card.kind === "question" && card.alerts?.[0].action?.label, "Sign in");
  assert.equal(card.kind === "question" && card.alerts && alertNeedKey(card.alerts[0]), "alert:example-proxy/sign-in:skyhost", "the button presses the plugin's own item");
  holds(w);
});

test("one-request-one-item: when the plugin clears its row, the same card stays (same id), without the button", () => {
  const w = empty();
  block(w, SIGN_IN);
  w.alerts = [alert()];
  const before = needsYou(w, clock).map(i => i.key);
  w.alerts = [];
  const after = needsYou(w, clock);
  assert.deepEqual(after.map(i => i.key), before);
  assert.equal(after[0].kind === "question" && after[0].alerts, undefined);
});

test("one-request-one-item: no merge without the same agent and the same target", () => {
  // An unrelated open card from the same agent stays its own item, and so does the plugin's row.
  const w = empty();
  block(w, "Approve the billing export in the vendor portal");
  w.alerts = [alert()];
  assert.deepEqual(needsYou(w, clock).map(i => i.kind).sort(), ["alert", "question"]);
  holds(w);
  // The same words from another agent: two items.
  const x = empty();
  block(x, SIGN_IN);
  x.alerts = [alert({ agentId: OTHER })];
  assert.deepEqual(needsYou(x, clock).map(i => i.kind).sort(), ["alert", "question"]);
  // No agent named: two items.
  const y = empty();
  block(y, SIGN_IN);
  y.alerts = [alert({ agentId: null })];
  assert.deepEqual(needsYou(y, clock).map(i => i.kind).sort(), ["alert", "question"]);
  // A title that names nothing but the action ("Sign in") never matches on the verb alone.
  assert.equal(alertCard(alert({ title: "Sign in" }), cards(y), y.obligations), null);
  // A question the agent asked (not a blocked task's card) stays its own item.
  const z = empty();
  needsYouQuestions(z, MAIN, { kind: "decision", ask: "Pick the Skyhost plan", decisions: [{ question: "Which Skyhost plan should acme.example use?", options: [{ label: "Free" }, { label: "Pro" }], recommend: 0 }] }, "work-around", clock, null);
  z.alerts = [alert()];
  assert.deepEqual(needsYou(z, clock).map(i => i.kind).sort(), ["alert", "question"]);
});

test("one-request-one-item: two open cards that both name the target keep every item (never a guess)", () => {
  const w = empty();
  const a = block(w, SIGN_IN);
  updateObligation(w, { title: "Move acme.example's mail to Skyhost", status: "blocked", need: "action", evidence: "Records ready.", ask: "Turn on Skyhost mail routing for acme.example", caller: MAIN, new: true });
  syncTaskQuestions(w, clock);
  assert.equal(cards(w).filter(isOpen).length, 2, a.id);
  w.alerts = [alert()];
  assert.deepEqual(needsYou(w, clock).map(i => i.kind).sort(), ["alert", "question", "question"]);
});

test("one-request-one-item: a blocked task asked again while its card is open rewords that card (same id), keyed by the task", () => {
  const w = empty();
  const o = block(w, "Trust Skyhost from the card in this chat");
  const [first] = cards(w);
  block(w, "Trust Skyhost again from the new card (its access changed)", o.id);
  const open = cards(w).filter(isOpen);
  assert.equal(open.length, 1);
  assert.equal(open[0].id, first.id, "the same card, not a closed one and a new one");
  assert.equal(open[0].question, "Trust Skyhost again from the new card (its access changed)");
  assert.equal(open[0].askedAt, first.askedAt, "one age per ask: the item keeps its place");
  assert.equal(needsYou(w, clock).length, 1);
  // Another task's ask never rewords it, whatever the words.
  updateObligation(w, { title: "A second service", status: "blocked", need: "action", evidence: "x", ask: "Trust Skyhost again from the new card (its access changed)", caller: MAIN, new: true });
  syncTaskQuestions(w, clock);
  assert.equal(cards(w).filter(q => q.id === first.id && isOpen(q)).length, 1);
  // Once answered, a new ask is a new step: its own card.
  developerAnswer(w, first.id, "A", undefined, "send", clock);
  block(w, SIGN_IN, o.id);
  const next = cards(w).filter(q => q.taskId === o.id && isOpen(q));
  assert.equal(next.length, 1);
  assert.notEqual(next[0].id, first.id);
  holds(w);
});

test("one-request-one-item: the agent's text leads to one call (update_obligation names the card; needs_you points at it)", () => {
  const w = empty();
  const o = block(w, "Trust Skyhost from the card in this chat");
  const [q] = cards(w);
  const note = coverNote(w, o.id);
  assert.ok(note && note.includes(q.id), `update_obligation names the card it made: ${note}`);
  assert.match(note!, /questions=\["Q\d+"\]/);
  // Pointing at an action card with kind action is the path the note gives, so it is accepted.
  assert.deepEqual(validateNeedsYou({ ask: "Trust Skyhost from the card in this chat", kind: "action", questions: [q.id] }, r => r).questions, [q.id]);
  const r = needsYouQuestions(w, MAIN, { kind: "action", ask: "Trust Skyhost from the card in this chat", questions: [q.id] }, "work-around", clock, null);
  assert.deepEqual(r.questionIds, [q.id]);
  // The agent's own next step is not a second ask for the developer.
  assert.deepEqual(joinedAsks("Trust Skyhost from the card in this chat; I'll send the sign-in next"), ["Trust Skyhost from the card in this chat; I'll send the sign-in next"]);
  assert.equal(joinedAsks("Trust Skyhost from the card, then I'll start the sign-in").length, 1);
  assert.equal(joinedAsks("Trust Skyhost from the card; approve the DNS change").length, 2, "two things for the developer are still two asks");
});

test("one-request-one-item: kind action may point only at an action card", () => {
  const w = empty();
  const d = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the Skyhost plan", decisions: [{ question: "Which Skyhost plan should acme.example use?", options: [{ label: "Free" }, { label: "Pro" }], recommend: 0 }] }, "work-around", clock, null);
  assert.throws(() => needsYouQuestions(w, MAIN, { kind: "action", ask: "Pick the plan", questions: [d.questionIds[0]] }, "work-around", clock, null), /kind "decision"/);
});

test("one-request-one-item: an answer given to a card's old words is refused once the card was reworded (CodeRabbit, #1096)", () => {
  const w = empty();
  const o = block(w, "Trust Skyhost from the card in this chat");
  const [q] = cards(w);
  const seen = q.question;
  block(w, SIGN_IN, o.id);
  assert.equal(q.question, SIGN_IN, "reworded in place");
  assert.throws(() => developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, { asked: seen }), /changed since you saw it, so nothing was sent\. It now asks: Sign in to Skyhost/);
  assert.ok(!q.answer, "nothing recorded on the new ask");
  developerAnswer(w, q.id, "A", undefined, "send", clock, undefined, { asked: SIGN_IN });
  assert.equal(w.questions.find(x => x.id === q.id)?.answer?.choice, "A", "the words on screen are the words on the card: the answer is recorded");
  // Every surface the developer answers from sends what it showed.
  const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.match(src("client/questions.tsx"), /const input = \{ workspaceId: w\.id, questionId: q\.id, choice: chosen, words: said, action, asked: q\.question/);
  assert.match(src("client/brief.tsx"), /qid: doneQ\.id, asked: doneQ\.question[\s\S]*action: "send", asked: card\.asked/);
  assert.match(src("client/row-chips.tsx"), /action: "send", asked: t\.asked/);
});

test("one-request-one-item: an agent's answer_question (no asked) answers the card as it stands", () => {
  const w = empty();
  const o = block(w, "Trust Skyhost from the card in this chat");
  const [q] = cards(w);
  block(w, SIGN_IN, o.id);
  developerAnswer(w, q.id, "A", undefined, "send", clock);
  assert.equal(q.answer?.choice, "A");
});

test("one-request-one-item: every plugin item about the same card rides it, with its words, keyed buttons and failures (CodeRabbit, #1096)", () => {
  const w = empty();
  block(w, SIGN_IN);
  w.alerts = [alert(), alert({ source: "acme-vault", key: "account:skyhost", title: "Skyhost sign-in", detail: "Use the ops@acme.example account.", action: null, failed: null }),
    alert({ key: "sign-in:skyhost-2", failed: { text: "The link expired", at: iso(clock) } })];
  const items = needsYou(w, clock);
  assert.equal(items.length, 1, `one request, one item: ${items.map(i => i.key).join(", ")}`);
  const [card] = items;
  assert.ok(card.kind === "question");
  assert.equal(card.alerts?.length, 3, "all three ride the card, none stays a row of its own");
  assert.equal(card.alerts?.find(a => a.source === "acme-vault")?.detail, "Use the ops@acme.example account.", "a button-less item's instructions are kept");
  assert.equal(card.alerts?.find(a => a.source === "acme-vault")?.action, null);
  assert.equal(alertFailed(card.alerts!.find(a => a.key === "sign-in:skyhost-2")!), "Didn't work: The link expired");
  holds(w);
  const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.match(src("client/card-alert.tsx"), /<AlertAction key=\{alertId\(a\)\}/, "the card's button is keyed by its item: a typed value never moves to another");
  assert.match(src("client/card-alert.tsx"), /a\.detail\?\.trim\(\) && <RichText/, "the card draws the plugin's words");
  assert.match(src("client/needs-you.tsx"), /case "question": return <>\s*\{!!item\.alerts && <CardAlert [^\n]*part="buttons"/, "the row draws the card's own keyed buttons");
  assert.match(src("client/needs-you.tsx"), /item\.kind === "question" && item\.alerts\?\.map\(a => a\.failed/, "the row says why a carried press failed");
});

test("one-request-one-item: a dismissed plugin item doesn't come back on the card (CodeRabbit, #1096)", () => {
  const w = empty();
  w.alerts = [alert()];
  w.dismissed = [{ key: "alert:example-proxy/sign-in:skyhost", print: "alert:example-proxy/sign-in:skyhost|Sign in to Skyhost|warning", title: "Sign in to Skyhost", at: iso(clock), by: "developer" }];
  assert.equal(needsYou(w, clock).length, 0, "dismissed before the card existed");
  block(w, SIGN_IN);
  const items = needsYou(w, clock);
  assert.equal(items.length, 1, "the card itself stays");
  assert.equal(items[0].kind === "question" && items[0].alerts, undefined, "without the dismissed button");
  holds(w);
  // The plugin says something new (another title): it comes back, on the card.
  w.alerts = [alert({ title: "Sign in to Skyhost again" })];
  const back = needsYou(w, clock);
  assert.equal(back[0].kind === "question" && back[0].alerts?.length, 1);
});

test("one-request-one-item: the list copy matches a card by its task's creator too (CodeRabbit, #1096)", () => {
  // Main agent A made the task, B blocked it: the card is B's ask about A's task. An item naming A matches on the
  // whole workspace, and so on the list copy every client surface reads.
  const w = empty();
  const o = block(w, SIGN_IN);
  o.createdBy = "agent-a";
  const [q] = cards(w);
  q.askedBy = "agent-b";
  w.alerts = [alert({ agentId: "agent-a" })];
  assert.equal(alertCard(w.alerts[0], w.questions, w.obligations)?.id, q.id);
  const list = listForm({ ...w, settled: 0, settledPrs: 0, settledTasks: 0, settledQuestions: 0 } as never) as ListWorkspace;
  assert.equal(list.obligations.find(t => t.id === o.id)?.createdBy, "agent-a");
  assert.equal(alertCard(w.alerts[0], list.questions, list.obligations)?.id, q.id, "the same match on the list copy");
});

test("one-request-one-item: \"I'll need you to …\" is the developer's ask, not the agent's own step (CodeRabbit, #1096)", () => {
  assert.equal(joinedAsks("I'll need you to approve DNS; approve the certificate").length, 2);
  assert.equal(joinedAsks("Approve DNS; we'll need your sign-off on the certificate").length, 2);
  assert.equal(joinedAsks("Approve DNS; I'll send the sign-in next").length, 1, "a real next step of the agent's stays out");
});

test("one-request-one-item: the kind-action refusal ends with one valid call to copy (CodeRabbit, #1096)", () => {
  const w = empty();
  const d = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the Skyhost plan", decisions: [{ question: "Which Skyhost plan should acme.example use?", options: [{ label: "Free" }, { label: "Pro" }], recommend: 0 }] }, "work-around", clock, null);
  const id = d.questionIds[0];
  let message = "";
  try { needsYouQuestions(w, MAIN, { kind: "action", ask: "Pick the plan", questions: [id] }, "work-around", clock, null); } catch (e) { message = (e as Error).message; }
  const m = /Example: needs_you (\{.*\})$/.exec(message);
  assert.ok(m, message);
  const call = JSON.parse(m![1]);
  assert.deepEqual(validateNeedsYou(call, r => r).questions, [id], "the example is a call needs_you accepts");
  assert.equal(call.kind, "decision");
});

test("a task renamed while its ask stands renames its open card in place, a stored one too", () => {
  const w = empty();
  const o = block(w, SIGN_IN);
  const { id, askedAt } = cards(w)[0]!;
  updateObligation(w, { id: o.id, status: "blocked", title: "connect Skyhost after beta.4", caller: MAIN });
  assert.equal(syncTaskQuestions(w, clock + 60_000), true);
  assert.deepEqual(cards(w).map(q => [q.id, q.askedAt, q.title, q.question, isOpen(q)]), [[id, askedAt, "Connect Skyhost after beta.4", SIGN_IN, true]]);
  assert.equal(syncTaskQuestions(w, clock + 60_000), false, "settled: nothing to write again");
  // Stored with the old title by an earlier version: the next read of the workspace puts it right.
  Object.assign(cards(w)[0]!, { title: TASK, taskRevision: 0 });
  assert.equal(syncTaskQuestions(w, clock + 60_000), true);
  assert.deepEqual(cards(w).map(q => [q.id, q.title]), [[id, "Connect Skyhost after beta.4"]]);
  holds(w);
  cards(w)[0]!.answer = { choice: null, text: "Done", at: iso(clock), by: "developer" } as never;
  syncTaskQuestions(w, clock + 60_000);
  assert.equal(cards(w).length, 1, "answered after the rename: not asked again");
});

test("a task renamed after its ask was answered or dismissed doesn't ask it again; a new ask does", () => {
  for (const settled of [{ answer: { choice: null, text: "Done", at: iso(clock), by: "developer" } }, { closed: { at: iso(clock), by: null, reason: DISMISS_REASON } }]) {
    const w = empty();
    const o = block(w, SIGN_IN);
    Object.assign(cards(w)[0]!, settled);
    updateObligation(w, { id: o.id, status: "blocked", title: "Connect Skyhost after beta.4", caller: MAIN });
    syncTaskQuestions(w, clock);
    assert.deepEqual(cards(w).map(q => [q.title, isOpen(q)]), [[TASK, false]], "the settled card keeps the title it was settled under");
    block(w, "Pick the plan in Skyhost, then tell me", o.id);
    assert.deepEqual(cards(w).map(q => [q.title, isOpen(q)]), [[TASK, false], ["Connect Skyhost after beta.4", true]]);
  }
});
