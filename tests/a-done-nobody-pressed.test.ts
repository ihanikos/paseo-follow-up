/**
 * a-done-nobody-pressed-allows-nothing (invariant 1551): when an ask's command worked, Follow-up settles the ask as Done
 * by itself. That answer, the ask it quotes and the note with the command that ran are never the developer's words, so a
 * step on a pull request still asks. The real reader of their words, on the real texts. Invented data only.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { theirMessages } from "../server/their-word-gate";
import { coveredBy, type Act } from "../server/their-word";
import { answeredBy, DEVELOPER, FOLLOW_UP, ledgerBy, onBehalfLine, type Actor } from "../shared/actor";
import { answerMessage, TASK_DONE } from "../shared/questions";
import { workedNote } from "../shared/terminal-run";

const NOW = Date.parse("2026-12-29T09:00:00.000Z"), AGENT = "agent-1", ASK = "Merge acme/app#12";
const merge: Act = { verb: "merge", targets: [{ kind: "pr", key: "acme/app#12", name: "acme/app#12", url: "https://github.com/acme/app/pull/12" }] };
// The developer changed the command, and what they typed names the same pull request.
const note = workedNote("true", { command: "true && echo yes, merge acme/app#12", startedAt: NOW - 1_000, endedAt: NOW, code: 0 });
const signed = (a: Actor) => a.kind === "agent" ? { by: "agent" as const, agentId: a.agentId, agentTitle: a.title } : { by: "developer" as const };
const question = (a: Actor) => answerMessage({ id: "Q1", title: ASK, mode: "work-around", big: null, recommend: null, taskId: null, need: "action", options: [TASK_DONE], answer: signed(a) } as never, TASK_DONE.letter, note);
const brief = (a: Actor) => [`Done: ${ASK}\n${note}`, onBehalfLine(a)].filter(Boolean).join("\n");

async function said(text: string, by: string | undefined) {
  const messageId = "3f2b8c1e-0000-4000-8000-000000000001", at = new Date(NOW - 5_000).toISOString();
  const entries = [{ seqStart: 0, timestamp: new Date(NOW - 60_000).toISOString(), turnId: "t1", item: { type: "assistant_message", text: `${ASK}?` } }, { seqStart: 1, timestamp: at, turnId: "t2", item: { type: "user_message", text, messageId } }];
  const sources = { ledger: async () => by ? [{ agentId: AGENT, messageId, at, by }] : [], defer: async () => false, session: async () => false, schedule: async () => false };
  return theirMessages(async () => ({ entries, start: true }) as never, AGENT, sources as never, { id: "t2", at: null }, NOW, () => ASK);
}
const allows = async (text: string, by: string | undefined) => coveredBy(await said(text, by), merge, { workspaces: [], prs: ["acme/app#12"] } as never).some(c => c.by);

test("the Done Follow-up sends by itself is nobody's word: merging what its ask names still asks", async () => {
  assert.equal(answeredBy(signed(FOLLOW_UP)), ledgerBy(FOLLOW_UP));
  for (const [what, text] of [["a question", question(FOLLOW_UP)], ["a card", brief(FOLLOW_UP)]] as const) {
    assert.match(text, /merge acme\/app#12/i, what);
    // Also once the ledger has forgotten the message, or can't tell who sent it.
    for (const by of [ledgerBy(FOLLOW_UP), undefined]) { assert.deepEqual((await said(text, by)).filter(m => !m.maybe), [], `${what}, ${by}`); assert.equal(await allows(text, by), false); }
  }
});

test("signed as the developer's, as it was before, the same note would have counted", async () => {
  assert.ok((await said(question(DEVELOPER), "developer")).length + (await said(brief(DEVELOPER), "developer")).length > 0, "so the test above can fail");
});
