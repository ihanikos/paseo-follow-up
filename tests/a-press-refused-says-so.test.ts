import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { bundleStores, fakeHost, settle } from "./client-stores";
import { fileTempDir, testStore } from "./support/store-temp-dir";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";

// a-read-only-item-has-one-read (invariant 318, amended): a Read or Later that couldn't be done was answered "done", so
// the page showed the row as put off while it still needed an answer. Fictional: "harbor-1" is an agent nobody here knows.
const NOW = Date.parse("2026-12-02T10:01:00Z"), at = "2026-12-02T10:00:00.000Z";
const agent = (id: string, more: Partial<AgentInfo> = {}): AgentInfo => ({ id, workspaceId: "w1", parentAgentId: null, title: "Glaze tests", status: "idle", archivedAt: null, updatedAt: at, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...more });

async function inboxWith(look: Directory["agent"], status?: Directory["status"]) {
  const dir = fileTempDir("refused-");
  const directory: Directory = { agents: async () => [], workspaces: async () => [], agent: look, ...(status ? { status } : {}), tail: async () => [], clearAttention: async () => undefined };
  const inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, guard: async () => null, now: () => NOW });
  return inbox;
}

test("a press on an agent this host never had is refused and leaves nothing behind", async () => {
  const inbox = await inboxWith(async () => null);
  for (const action of ["snooze", "sign_off", "mute_turn", "unsnooze"] as const) {
    const { results } = await inbox.act({ action, agentIds: ["harbor-1"], until: "next-event" });
    assert.deepEqual(results, [{ agentId: "harbor-1", ok: false, cameBack: false }], action);
  }
  assert.deepEqual((await inbox.store.snapshot()).entries, {});
});

test("an agent of this host is never refused: just started, in a background workspace, archived, or not looked up", async () => {
  const known: Record<string, () => Promise<AgentInfo | null>> = {
    // Neither has an entry yet, nor is in the lists: only the lookup of the one agent finds them.
    "kiln-new": async () => agent("kiln-new", { status: "initializing" }),
    "kiln-background": async () => agent("kiln-background", { workspaceId: "w-background" }),
    "kiln-unanswered": async () => { throw new Error("Paseo didn't answer"); },
    // Its entry is here though Paseo dropped it.
    "kiln-gone": async () => null,
  };
  const inbox = await inboxWith(id => known[id]!());
  await inbox.apply([{ agentId: "kiln-gone", event: { type: "reconcile", detail: "Finished" } }]);
  for (const action of ["snooze", "sign_off"] as const) {
    const { results } = await inbox.act({ action, agentIds: Object.keys(known), until: "next-event" });
    assert.deepEqual(results.map(r => [r.agentId, r.ok]), Object.keys(known).map(id => [id, true]), action);
  }
});

const row = { agentId: "a1", workspaceId: "w1", title: "Glaze tests", workspaceTitle: "Glaze tests", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
  needs: { reasons: [{ reason: "finished", dedupeKey: "f1", detail: "Finished", at }], since: at }, snooze: null, signedOffAt: null, undoable: false, muteTurn: false, seq: 1, brief: null };
const list = (rows: unknown[], etag: string) => ({ etag, enabled: true, rows, unsorted: null, firstRun: false, batchUndo: null, signOffs: 0, error: null, overseer: null });
type Row = { needs: unknown; snooze: unknown };
type Store = { rows(): Row[]; recent(): { agentIds: string[]; batch: boolean; label: string } | null; signOff(ids: string[]): Promise<void>; snooze(ids: string[], until: string): Promise<void>; stop(): void };

for (const [press, cameBack, said, name] of [
  ["signOff", false, ["Couldn't mark Glaze tests read. It still needs you."], "and the page says so"],
  ["snooze", false, ["Couldn't put Glaze tests off. It still needs you."], "and the page says so"],
  ["signOff", true, [], "and no error, for something new came meanwhile"],
] as const)
  test(`${press} refused: the row is back as it was, no Undo, ${name}`, { timeout: 60_000 }, async () => {
    const stores = await bundleStores(), told: string[] = [];
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
    // The copy that draws the page is another one: its ToastHost shows what this copy's store says.
    const page = globalThis as { __followUpTell?: Set<(message: string) => void> }; page.__followUpTell = new Set([(m: string) => { told.push(m); }]);
    let answer!: (v: unknown) => void;
    const host = fakeHost(false, { "follow.inbox-list": list([row], "e1"), "follow.inbox-act": new Promise(r => { answer = r; }) });
    const inbox = stores.createInboxStore(host.client as never) as unknown as Store;
    try {
      for (let t = 0; t < 1_000; t += 250) { mock.timers.tick(250); await settle(); }
      assert.ok(inbox.rows()[0]?.needs && !inbox.rows()[0]!.snooze, "the fixture's agent asks");
      const pressed = inbox[press](["a1"], "2026-12-02T11:00:00.000Z");
      assert.ok(!inbox.rows()[0]!.needs || !!inbox.rows()[0]!.snooze, "gone at the click");
      answer({ results: [{ agentId: "a1", ok: false, cameBack }] }); await pressed; await settle();
      assert.ok(inbox.rows()[0]!.needs && !inbox.rows()[0]!.snooze, "back in Needs you");
      assert.equal(inbox.recent(), null, "nothing to undo");
      assert.deepEqual(told, said);
    } finally { delete page.__followUpTell; inbox.stop(); mock.timers.reset(); }
  });

test("a batch where some moved on keeps its Undo for the ones that were read", { timeout: 60_000 }, async () => {
  const stores = await bundleStores();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const ids = ["a1", "a2", "a3"], answers: Record<string, unknown> = { "follow.inbox-list": list(ids.map(agentId => ({ ...row, agentId })), "e1") };
  try {
    // One left: no longer a batch, for the worker keeps one to undo only when more than one was done.
    for (const [moved, left, batch] of [[["a3"], ["a1", "a2"], true], [["a2", "a3"], ["a1"], false]] as const) {
      answers["follow.inbox-act"] = { results: ids.map(agentId => ({ agentId, ok: !(moved as readonly string[]).includes(agentId), cameBack: (moved as readonly string[]).includes(agentId) })) };
      const inbox = stores.createInboxStore(fakeHost(false, answers).client as never) as unknown as Store;
      for (let t = 0; t < 1_000; t += 250) { mock.timers.tick(250); await settle(); }
      await inbox.signOff(ids); await settle();
      const undo = inbox.recent();
      assert.deepEqual([undo?.agentIds, undo?.batch], [left, batch]);
      inbox.stop();
    }
  } finally { mock.timers.reset(); }
});

test("with two toast hosts on the page, one closing leaves the other hearing", async () => {
  const { drawsTold } = await import("../client/toast-store");
  const hears = () => (globalThis as { __followUpTell?: Set<unknown> }).__followUpTell?.size ?? 0;
  const sidebar = drawsTold(), panel = drawsTold();
  panel(); assert.equal(hears(), 1);
  sidebar(); assert.equal(hears(), 0);
});

test("a lookup that never answers doesn't hold the press, and Read on Unsorted looks nobody up", { timeout: 60_000 }, async () => {
  let looks = 0;
  const inbox = await inboxWith(() => { looks++; return new Promise(() => undefined); });
  mock.timers.enable({ apis: ["setTimeout"] });
  // Under the 500 ms every press is answered in (tests/rpc-ack.test.ts); out of time is unknown, never refused.
  const pressed = inbox.act({ action: "sign_off", agentIds: ["kiln-new"] });
  try { while (!looks) await settle(); mock.timers.tick(450); } finally { mock.timers.reset(); }
  assert.deepEqual((await pressed).results, [{ agentId: "kiln-new", ok: true, cameBack: false }]);
  assert.equal(looks, 1);
  await inbox.act({ action: "unsorted_sign_off", agentIds: ["kiln-2", "kiln-3"] });
  assert.equal(looks, 1);
});

test("an agent Paseo listed already is known without asking", async () => {
  let looks = 0;
  const inbox = await inboxWith(() => { looks++; return new Promise(() => undefined); }, id => id === "kiln-listed" ? "running" : null);
  assert.deepEqual((await inbox.act({ action: "set_finish_flags", agentIds: ["kiln-listed"], value: false })).results, [{ agentId: "kiln-listed", ok: true, cameBack: false }]);
  assert.equal(looks, 0);
});

test("a Read on a row this store doesn't hold yet leaves what the agent asked since", { timeout: 60_000 }, async () => {
  const stores = await bundleStores(), inbox = await inboxWith(async () => null);
  await inbox.apply([{ agentId: "a1", event: { type: "reconcile", detail: "Finished" } }]);
  const shown = (await inbox.store.snapshot()).entries.a1!.seq;
  await inbox.act({ action: "sign_off", agentIds: ["a1"] });
  await inbox.apply([{ agentId: "a1", event: { type: "crash", detail: "Something newer" } }]);
  const sent: unknown[] = []; let down = false;
  const host = fakeHost(true), rpc = host.client.rpc as (c: { name: string }, i: unknown) => Promise<unknown>;
  host.client.rpc = (async (c: { name: string }, i: { seqs?: object }) => { if (c.name !== "follow.inbox-act") return rpc(c, i); if (down) throw new Error("down"); sent.push(i.seqs); return inbox.act(i as never); }) as never;
  type WithSeqs = Omit<Store, "signOff"> & { signOff(ids: string[], options: { seqs: Record<string, number> }): Promise<void> };
  const store = stores.createInboxStore(host.client as never) as unknown as WithSeqs;
  try {
    await store.signOff(["a1"], { seqs: { a1: shown } });
    assert.ok((await inbox.store.snapshot()).entries.a1!.needs, "the newer ask stays");
    // Queued while the host can't be reached: sent later with the same seq.
    down = true; await store.signOff(["a1"], { seqs: { a1: shown } }); down = false;
    // Once the store holds the row, the row's own seq counts.
    host.push("follow.inbox-feed", list([{ ...row, seq: 7 }], "e7")); await settle();
    await store.signOff(["a1"], { seqs: { a1: shown } });
    assert.deepEqual(sent, [{ a1: shown }, { a1: shown }, { a1: 7 }]);
    assert.ok((await inbox.store.snapshot()).entries.a1!.needs);
  } finally { store.stop(); }
});
