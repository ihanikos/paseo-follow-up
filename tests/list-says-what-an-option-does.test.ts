import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ListCache } from "../server/list-cache";
import { developerAnswer } from "../server/questions";
import { DEVELOPER } from "../shared/actor";
import { listRpc } from "../shared/contracts";
import type { State } from "../shared/model";
import { clock, workspace } from "./fixtures";

// a-press-runs-any-plan, in a workspace: the app draws an option from the list, so the list says what the option does and the whole text it sends, and never the act itself. Invented data only.

const act = (sends?: { to: string; text: string }) => ({ id: randomUUID(), plan: randomUUID(), tool: "pr_step", args: { by: "secret-agent", tool: "merge", args: {} }, label: "Merge it", detail: "", items: [{ key: "example/app#1", name: "merging it", exact: "x" }], letter: "A", state: "held", ...(sends ? { sends } : {}) });
const card = (id: string, sends?: { to: string; text: string }) => ({ id, title: "Merge it?", question: "Now?", options: [{ letter: "A", label: "Do it" }, { letter: "B", label: "Not now" }], recommend: null, askedBy: "a", askedAt: new Date(clock).toISOString(), mode: "work-around", answer: null, closed: null, acts: [act(sends)] });

test("a card in a workspace can be pressed from what the app was sent, and the act itself never leaves the worker", () => {
  const w = workspace({ questions: [card("Q1"), card("Q2", { to: "example/app#1", text: "The whole answer." })] as never });
  const sent = listRpc.output!.parse({ ...new ListCache(s => s.workspaces).answer({ workspaces: [w] } as unknown as State), error: null }) as unknown as { workspaces: { questions: { id: string; options: { starts?: string; sends?: { text: string } }[] }[] }[] };
  const [one, two] = sent.workspaces[0]!.questions;
  assert.equal(two!.options[0]!.sends?.text, "The whole answer.");
  assert.ok(!JSON.stringify(sent).includes("secret-agent"));
  for (const q of [one!, two!]) developerAnswer(w, q.id, "A", undefined, "send", clock, DEVELOPER, { shown: { starts: q.options[0]!.starts, whole: true } });
  assert.equal(w.questions.filter(q => q.answer?.choice === "A").length, 2);
});
