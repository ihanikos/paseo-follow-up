import { rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { briefLines } from "../shared/dispatch";
import type { Ledger, Sources } from "../server/inbox-classifier";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import type { State } from "../shared/model";
import { chatRows, typedId } from "./support/typed";

// The Assistant's start gate end to end (a-true-quote-starts-it): start_workspace and dispatch say the same, and what
// goes to the new agent as the developer's words is the quote.

const NOW = Date.parse("2026-11-23T09:00:00.000Z");
const sources = (ledger: Ledger): Sources => ({ ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false });

async function fixture(t: { after(fn: () => unknown): void }) {
  const dir = await tempDir(t, "start-gate-");
  const ledger: Ledger = [];
  const agents: Record<string, { workspaceId: string }> = {};
  let tail: unknown[] = [];
  let n = 0;
  const paseo: OverseerPaseo = {
    workspaces: {
      async create() { const id = `w${++n}`; return { id, agents: { async create() { const aid = `a${n}`; agents[aid] = { workspaceId: id }; return { id: aid }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: { ref: (id: string) => ({
      refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id].workspaceId, status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null,
      send: async () => undefined,
      timeline: { refetch: async () => ({ entries: chatRows(tail, NOW) }) },
    }) },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-app" }] }) },
  } as unknown as OverseerPaseo;
  const inbox = {
    async list() { return { rows: [] }; }, async brief() { return null; },
    async noteDelivery(agentId: string, messageId: string | null, by?: "developer") { ledger.push({ agentId, messageId, at: new Date(NOW).toISOString(), ...(by ? { by } : {}) }); },
  };
  const state = { version: 1, workspaces: [] } as unknown as State;
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => state }, inbox, priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude", now: () => NOW,
    tight: async () => false, workspaces: async () => [], sources: sources(ledger) } as never);
  await overseer.start(paseo);
  const ov = (await overseer.state()).agentId!;
  const typed = (text: string) => { tail = [{ type: "user_message", messageId: typedId(), text }]; };
  /** The Overseer put up a needs_you card, and the developer typed `text` instead of clicking. */
  const typedAfterCard = (text: string, card: Record<string, unknown>) => { tail = [{ type: "user_message", messageId: typedId(), text: "anything new?" }, { type: "tool_call", name: "mcp__follow-up__needs_you", detail: card }, { type: "assistant_message", text: "Asked you on the card." }, { type: "user_message", messageId: typedId(), text }]; };
  const start = async (key: string, asked?: string) => await overseer.act(paseo, ov, "start_workspace", { task: `${key} fix it`, project: "acme-app", linear_key: key, ...(asked ? { asked } : {}) }) as { planId: string | null; blockers: string[]; said?: { text: string } };
  return { typed, typedAfterCard, start, overseer, paseo, ov, gate: (key: string | null) => overseer.newWorkspaceGate(paseo, key) };
}

test("without their words, or with words that aren't theirs, the refusal says what to do", async t => {
  const f = await fixture(t);
  f.typed("how many agents are running?");
  const refusal = (await f.start("ACME-12")).blockers.join(" ");
  assert.match(refusal, /pass their own words in asked, quoted exactly/); assert.match(refusal, /put it on a card/);
  assert.equal((await f.gate("ACME-12")).refusal, refusal, "dispatch's caller blocker says the same");
  assert.match((await f.start("ACME-12", "start ACME-12 right away please")).blockers.join(" "), /aren't in any message the developer wrote here.*Quote their words exactly/);
  // What they wrote comes back whole, with a "don't" the quote left out.
  f.typed("don't start a workspace yet, wait for me");
  assert.equal((await f.start("ACME-12", "start a workspace yet")).said?.text, "don't start a workspace yet, wait for me");
});

test("an answer to a card with several questions covers the issues it names", async t => {
  const f = await fixture(t);
  f.typedAfterCard("yes, both", { kind: "decision", ask: "Start workspaces for ACME-12 and ACME-14?" });
  for (const key of ["ACME-12", "ACME-14"]) assert.ok((await f.start(key, "yes, both")).planId, key);
  assert.equal((await f.start("ACME-99", "yes, both")).planId, null);
});

test("the Assistant's dispatch carries the developer's own words as theirs, and its brief as its own", async t => {
  const f = await fixture(t);
  const inputs: Record<string, unknown>[] = [];
  f.overseer.dispatcher = {
    preview: async input => { inputs.push(input); return { blockers: [], hash: "h", title: "t", branch: "b", base: { name: "main" }, where: { projectName: "acme-app", projectId: "p" }, instructions: "Work on it." }; },
    dispatch: async () => ({ dispatchId: "d", record: { title: "t", branch: "b", projectName: "acme-app" } }),
    projects: async () => [{ id: "p", name: "acme-app" }],
  };
  const paraphrase = "ACME-12 goes first; the mobile half waits.";
  // The brief goes as `context`, headed as the Assistant's words: never as the note, which is the developer's.
  const context = briefLines(paraphrase, ["ACME-12"]);
  f.typed("start ACME-12, keep the old endpoint working. How is the export?");
  await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: paraphrase, linear_key: "ACME-12" });
  assert.deepEqual(inputs.at(-1), { source: "ACME-12", actionId: "pr", noted: true, context }, "nothing quoted: no note");
  const asked = "start acme-12, keep the old endpoint working";
  await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: paraphrase, linear_key: "ACME-12", asked });
  assert.deepEqual(inputs.at(-1), { source: "ACME-12", asked, note: "start ACME-12, keep the old endpoint working", actionId: "pr", noted: true, context });
  // Work with no issue has no other home: its task text is the source.
  f.typed("open a workspace for the flaky login test");
  await f.overseer.act(f.paseo, f.ov, "start_workspace", { task: "Fix the flaky login test" });
  assert.deepEqual(inputs.at(-1), { source: "Fix the flaky login test", actionId: "pr", noted: true });
});
