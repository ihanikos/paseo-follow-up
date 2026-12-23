import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import { askQuestion, settleAsks } from "../server/questions";
import { allNeeds } from "../shared/attention";
import { briefQuestionsEvent, briefStep, RESOLVED, type BriefContent } from "../shared/brief";
import { closedLine, isOpen } from "../shared/questions";
import { isMoot, mootNote } from "../shared/errors";
import { clock, workspace } from "./fixtures";
import { queueEngine } from "./support/queue";

/**
 * Invariant 1226, an-archived-workspace-asks-nothing. A user reported it: a scheduled run asked a question and ended, its
 * workspace was archived with the question open, and an answer said only "Q1 not sent". The question stayed open for good.
 */
const asked = (patch = {}) => {
  const w = workspace({ id: "w1", mainAgentId: "main", ...patch });
  askQuestion(w, "main", { title: "Retry window", question: "How long should we retry?", options: [{ letter: "A", label: "An hour" }, { letter: "B", label: "A day" }], recommend: "A" } as never, "work-around", clock);
  return w;
};
async function rig(t: { after(fn: () => unknown): void }, w = asked()) {
  const root = await tempDir(t, "archived-asks-nothing-");
  const store = testStore(Store, root); store.normalize = settleAsks;
  await store.mutate(s => { s.workspaces.push(w); });
  const sent: string[] = [];
  const gateway = { observe: async () => ({ busy: false, reason: null, archived: true }), send: async (_w: unknown, text: string) => { sent.push(text); }, label: async () => {} } as unknown as Gateway;
  const engine = new Engine(store, { observe: async () => new Map() } as never, gateway, () => clock);
  await queueEngine(engine, gateway, root);
  const question = async () => (await store.snapshot()).workspaces[0].questions[0];
  const archive = (archived: boolean) => store.mutateWorkspace("w1", x => { x.archived = archived; });
  return { store, engine, sent, question, archive };
}

test("archiving a workspace closes its open questions; unarchiving opens the same ones again", async t => {
  const f = await rig(t);
  assert.ok(isOpen(await f.question()));
  await f.archive(true);
  const closed = await f.question();
  assert.equal(isOpen(closed), false); assert.equal(closedLine(closed), "Workspace archived");
  await f.archive(false);
  assert.ok(isOpen(await f.question()));
  assert.equal(allNeeds((await f.store.snapshot()).workspaces[0], clock).filter(i => i.kind === "question").length, 1, "back in Needs you");
  assert.deepEqual(f.sent, [], "no agent hears about it");
});

test("an answered, withdrawn or dismissed question stays as it was through an archive", async t => {
  const f = await rig(t);
  await f.engine.dismiss("w1", "Q1", false);
  const before = await f.question();
  await f.archive(true); assert.deepEqual(await f.question(), before);
  await f.archive(false); assert.deepEqual(await f.question(), before);
});

test("a question an earlier version left open in an archived workspace closes when the state is loaded", async t => {
  const root = await tempDir(t, "archived-asks-old-");
  await writeFile(join(root, "state.json"), JSON.stringify({ version: 1, workspaces: [asked({ archived: true })] }));
  const store = testStore(Store, root); store.normalize = settleAsks;
  assert.equal(isOpen((await store.snapshot()).workspaces[0].questions[0]), false);
});

test("an answer from a card still on screen says the workspace was archived, records nothing and sends nothing", async t => {
  const f = await rig(t);
  await f.archive(true);
  const error = await f.engine.answer("w1", "Q1", "A", undefined, "send").then(() => null, e => e as Error);
  assert.match(error!.message, /^Q1 was closed because its workspace was archived, so nothing was sent\./);
  assert.ok(isMoot(error), "nothing to retry");
  assert.equal(mootNote(error), "This workspace was archived. Your pick wasn't sent. Unarchive it in Paseo to answer.");
  assert.equal((await f.question()).answer, null); assert.deepEqual(f.sent, []);
});

test("the agent's card that points at the question says the workspace was archived, not that the agent withdrew it", () => {
  const w = asked();
  const content = { source: "agent", kind: "decision", ask: "How long should we retry?", sourceLine: "From the agent", decisions: [] } as unknown as BriefContent;
  const at = new Date(clock).toISOString();
  const brief = briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", content, flagged: true, seq: 1, questionIds: ["Q1"] }, at).brief!;
  assert.equal(briefQuestionsEvent(brief, w.questions), null);
  w.archived = true; settleAsks(w);
  assert.equal(briefStep(brief, briefQuestionsEvent(brief, w.questions)!, at).brief!.outcome, RESOLVED.archived);
});

test("a task blocked on the developer gets no card while its workspace is archived, and its own back after", () => {
  const w = workspace({ id: "w1", mainAgentId: "main", prs: [], obligations: [{ id: "ship", title: "Ship the export", status: "blocked", evidence: "Built.", afterPrs: [], ask: "May I ship the export today?", revision: 1, enable_follow_up: false }] } as never);
  settleAsks(w);
  assert.deepEqual(w.questions.map(isOpen), [true]);
  w.archived = true; settleAsks(w); settleAsks(w);
  assert.deepEqual(w.questions.map(isOpen), [false]);
  w.archived = false; settleAsks(w);
  assert.deepEqual(w.questions.map(q => [q.id, isOpen(q)]), [["Q1", true]]);
});
