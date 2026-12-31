import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { briefStep, briefQuestionsEvent, pastRows, pickedCount, askedDecisions, selectsFirst, sendBar, shownBrief, stillAsked, type Brief, type BriefContent } from "../shared/brief";
import type { Question } from "../shared/questions";
import { foldedAsk } from "../shared/needs-block";

// an-answered-question-leaves-the-card (2026-12-21, the developer): a Needs-you decision card held two questions
// ("0 of 2 picked", one "Send answers"). Picking only question 1 and sending it ("Send 1 of 2") recorded the answer,
// but question 1 stayed in the card and the header still read "0 of 2 picked".
// Root cause: each pick is answered as its own stored question (follow.answer-question), so question 2 keeps the brief
// open (briefQuestionsEvent waits for all), and the open card drew every decision of the brief and counted only the
// picks still in its drafts (cleared by the send): the answered decision came back unanswered.

const T0 = "2026-12-21T09:00:00.000Z";
const content = {
  source: "agent", kind: "decision", ask: "Two choices on the cache rollout", slim: false, flagged: true, sourceLine: null,
  context: null, mono: null, facts: [], links: [], moves: [], also: null,
  decisions: [
    { id: "Q41", question: "Which store backs the cache?", options: [{ letter: "A", label: "In memory", consequence: null }, { letter: "B", label: "On disk", consequence: null }, { letter: "C", label: "Both", consequence: null }], recommend: "A", chosen: null },
    { id: "Q42", question: "When does it turn on?", options: [{ letter: "A", label: "Next beta", consequence: null }, { letter: "B", label: "Behind a switch", consequence: null }, { letter: "C", label: "Later", consequence: null }], recommend: "B", chosen: null },
  ],
} as unknown as BriefContent;
const brief: Brief = briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", content, flagged: true, seq: 1, questionIds: ["Q41", "Q42"] }, T0).brief!;
const question = (id: string, answer: string | null): Question => ({
  id, title: brief.decisions.find(d => d.id === id)!.question, question: brief.decisions.find(d => d.id === id)!.question, options: brief.decisions.find(d => d.id === id)!.options,
  recommend: null, big: null, background: null, links: [], prKey: null, taskId: null, taskRevision: null, askedBy: "a1", askedAt: T0, mode: "stop",
  answer: answer ? { choice: answer, words: null, at: T0, by: "developer", delivery: { state: "sent", to: "a1", messageId: "m1", at: T0, reason: null } } : null,
  closed: null, via: "ask",
} as unknown as Question);

test("a partial send: the answered question leaves the open card, the count and Send bar cover the rest", () => {
  const questions = [question("Q41", "B"), question("Q42", null)];
  assert.equal(briefQuestionsEvent(brief, questions), null, "question 2 is open, so the stored brief stays open");
  const shown = shownBrief(brief, { brief }, questions);
  assert.equal(shown.brief.state, "open");
  assert.equal(shown.actionable, true);
  const open = stillAsked(shown.brief);
  assert.deepEqual(open.decisions.map(d => d.id), ["Q42"], "only question 2 is still asked");
  assert.equal(selectsFirst(open), false, "one question left reads as a one-question card (one tap sends)");
  assert.equal(askedDecisions(open).length, 1);
  assert.equal(pickedCount(open, {}), 0);
  assert.equal(sendBar(open, { Q41: "A" }).ready, false, "a stale pick on the answered question never counts");
  // The brief itself keeps both decisions, so its answered form shows both once question 2 is answered too.
  assert.equal(shown.brief.decisions.length, 2);
  const done = shownBrief(brief, { brief }, [question("Q41", "B"), question("Q42", "C")]);
  assert.equal(done.brief.state, "answered");
  assert.deepEqual(pastRows(stillAsked(done.brief)).map(r => r.answer), ["B · On disk", "C · Later"]);
});

test("three questions, one answered: the header reads the remaining two", () => {
  const three = { ...brief, decisions: [...brief.decisions, { ...brief.decisions[1], id: "Q43", question: "Who reviews it?" }], questionIds: ["Q41", "Q42", "Q43"] };
  const questions = [question("Q41", null), question("Q42", "A"), { ...question("Q42", null), id: "Q43" } as Question];
  const open = stillAsked(shownBrief(three, { brief: three }, questions).brief);
  assert.deepEqual(open.decisions.map(d => d.id), ["Q41", "Q43"]);
  assert.equal(selectsFirst(open), true);
  assert.equal(sendBar(open, { Q41: "A" }).label, "Send 1 of 2");
});

test("the card draws, counts and sends only what is still asked, on every surface (one BriefCard)", () => {
  const source = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8");
  assert.match(source, /const open = stillAsked\(b\);/);
  assert.match(source, /const multi = selectsFirst\(open\);/);
  assert.match(source, /<BriefBody b=\{open\}/);
  assert.match(source, /<SendBar b=\{open\}/);
  assert.match(source, /pickedCount\(open, sendablePicks\), total: askedDecisions\(open\)\.length/);
  assert.doesNotMatch(source, /selectsFirst\(b\)|pickedCount\(b,|<SendBar b=\{b\}|sendBar\(b, sendablePicks/, "no open-card path reads the whole brief");
  // Only the past (read-only) card draws the whole brief: every decision with what was picked.
  assert.deepEqual([...source.matchAll(/<BriefBody b=\{b\}[^\n]*/g)].map(m => /mode="readonly"/.test(m[0])), [true]);
});

test("the reduced card draws exactly as a card asked with that one question from the start", () => {
  const questions = [question("Q41", "B"), question("Q42", null)];
  // A native one-question card: the agent asked Q42 alone; the server names it by its question (foldedAsk).
  const nativeContent = { ...content, ask: "When should the cache turn on", decisions: [brief.decisions[1]] } as unknown as BriefContent;
  const native: Brief = briefStep(null, { type: "create", id: "brief:t2", turnId: "t2", content: nativeContent, flagged: true, seq: 2, questionIds: ["Q42"] }, T0).brief!;
  const nativeShown = stillAsked(shownBrief(native, { brief: native }, [question("Q42", null)]).brief);
  const reduced = stillAsked(shownBrief(brief, { brief }, questions).brief);
  // The same title (the client folds the reduced card's ask exactly as the server names a one-question brief) …
  assert.equal(foldedAsk(reduced.ask, reduced.questionIds, questions), "When does it turn on?");
  assert.equal(foldedAsk(native.ask, native.questionIds, [question("Q42", null)]), "When does it turn on?");
  // … the same one decision, and the same branch: one-tap QuestionBody, not the multi-question form.
  assert.deepEqual(reduced.decisions, nativeShown.decisions);
  assert.equal(selectsFirst(reduced), selectsFirst(nativeShown));
  assert.equal(selectsFirst(reduced), false);
  const source = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8");
  assert.match(source, /const titled = open !== b && workspace \? \{ \.\.\.b, ask: foldedAsk\(b\.ask, b\.questionIds, workspace\.questions\) \} : b;/);
  assert.match(source, /const askText = briefCardAsk\(titled,/);
});

test("an image pasted on the two-question card stays with the last question when the card reduces to it", () => {
  // Review on #1140: the reduced card draws the question block, which keeps its images under the question's draft,
  // not the card's; without the carry an image pasted before question 1 was answered elsewhere left the answer.
  const source = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8");
  assert.match(source, /const lastQ = open !== b && open\.decisions\.length === 1 && b\.questionIds\.includes\(open\.decisions\[0\]\.id\) && workspace \? questionDraftKey\(workspace\.id, open\.decisions\[0\]\.id\) : null;/);
  assert.match(source, /if \(!lastQ \|\| !img\.images\.length \|\| keptImages\(lastQ\)\?\.length\) return;\n\s+setDraftImages\(lastQ, img\.uploads\(\) \?\? \[\]\); img\.clear\(\); setCarried/);
  // The block mounts again after a carry, so it reads the images it was given.
  assert.match(source, /<QuestionBody key=\{`carried-\$\{carried\}`\}/);
});

test("the card follows its workspace's store, so an answer from elsewhere leaves it on a chat-only page", () => {
  // Found on #1140 (harness, 2026-12-21): question 1 answered through follow.answer-question alone, then the chat opened
  // in a fresh page: the card kept "0 of 2 picked" and question 1 for a minute. The card read deps.workspace(id) once
  // per render and never subscribed, so the list landing after the first frame never drew it again; with Home open
  // something else redrew it. Moments cards subscribe (useLive); the brief card now does too.
  const card = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8");
  const body = card.slice(card.indexOf("function BriefCardBody("));
  const sub = body.indexOf("useSyncExternalStore(deps.live?.subscribe ?? noLive, deps.live?.version ?? noVersion");
  assert.ok(sub > 0, "BriefCardBody subscribes to deps.live");
  assert.ok(sub < body.indexOf("const workspace = row.workspaceId ? deps.workspace(row.workspaceId)"), "before it reads the workspace");
  // Both places that build BriefDeps hand over the store their workspace() reads.
  // index.client.tsx reads and subscribes through one source, briefLive (`chatSource`): the store, plus the Assistant's asks
  // (invariant 1153), so both its reads and its redraws cover the store.
  const entry = readFileSync(new URL("../index.client.tsx", import.meta.url), "utf8");
  assert.match(entry, /workspace: id => briefLive\.get\(id\), live: briefLive,/);
  assert.match(entry, /const briefLive = chatSource\(store, extras\);/);
  const source = readFileSync(new URL("../client/assistant-asks.ts", import.meta.url), "utf8");
  assert.match(source, /get: \(id: string\) => id === ASSISTANT_KEY \? assistantAsksWorkspace\(extras\.overseer\(\)\) \?\? undefined : store\.get\(id\),/);
  assert.match(source, /subscribe\(listener: \(\) => void\) \{ const a = store\.subscribe\(listener\), b = extras\.subscribe\(listener\);/);
  assert.match(readFileSync(new URL("../client/home.tsx", import.meta.url), "utf8"), /workspace: id => f\.sources\.live\.get\(id\), live: f\.sources\.live,/);
});
